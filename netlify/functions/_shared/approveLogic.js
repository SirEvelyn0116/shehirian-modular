// Pure logic for the Phase 5 approve action — no I/O anywhere in this
// file (no DB, no GitHub, no env reads). Everything here takes plain data
// in and returns plain data out, specifically so the correctness-critical
// parts of the approve flow can be unit-tested with fixtures instead of a
// real database and a real GitHub commit. recipes-approve.js is the only
// caller; it does all the I/O and wires these together.
const { PUBLISHED, LIST_FIELDS, isListPath, parseFieldPath, getFieldValue, setFieldValue } = require('./fieldPath');
const { isFilled } = require('./listItems');

// The conflict-guard comparison. For each pending edit, compares the value
// currently live in `allRecipesJson` at the edit's fieldPath against the
// value the edit recorded as "current" when it was staged (`old_value`).
//
//   current === new_value  -> alreadyAppliedInFile: nothing to write. This
//     is either a genuine no-op re-edit, or the crash-recovery case (see
//     recipes-approve.js's ordering comment): a previous invocation's
//     commit already landed this exact value but didn't finish its
//     bookkeeping. Either way, applying it again would be a no-op commit.
//   current === old_value  -> toApply: clean, nothing else has touched
//     this field since it was staged.
//   current is anything else -> conflict: the live value moved to a THIRD
//     value since this edit was staged (someone else's change landed).
//     Recipe-not-found (removed/renamed since staging) is also a conflict
//     — there's nowhere safe to apply it.
//
// No writes happen here — this only classifies. Callers can safely bail
// out after calling this with nothing having changed anywhere.
function classifyEdits(allRecipesJson, edits) {
  const recipesBySlug = {};
  (allRecipesJson.recipes || []).forEach((r) => { recipesBySlug[r.slug] = r; });

  const toApply = [];
  const conflicts = [];
  const alreadyAppliedInFile = [];

  // A whole-list edit ("Match English") replaces the list, so an item edit
  // on the same recipe, language and list in the same batch would be
  // written into (or over) the wrong shape. The list edit wins and the item
  // edit is skipped as a conflict. edit-create.js keeps the two from being
  // pending together in normal use; this is the safety net.
  const listKeys = new Set(
    edits.filter((e) => isListPath(e.field_path)).map((e) => `${e.recipe_slug}|${e.lang}|${e.field_path}`),
  );

  edits.forEach((edit) => {
    const recipe = recipesBySlug[edit.recipe_slug];
    if (!recipe) {
      conflicts.push({ ...edit, reason: 'recipe-not-found', currentValue: null });
      return;
    }

    const { key, index } = parseFieldPath(edit.field_path);
    if (index !== null && listKeys.has(`${edit.recipe_slug}|${edit.lang}|${key}`)) {
      conflicts.push({ ...edit, reason: 'replaced-by-list', currentValue: getFieldValue(recipe, edit.field_path, edit.lang) });
      return;
    }

    const currentValue = getFieldValue(recipe, edit.field_path, edit.lang);
    if (currentValue === edit.new_value) {
      alreadyAppliedInFile.push({ ...edit, currentValue });
    } else if (currentValue !== edit.old_value) {
      conflicts.push({ ...edit, reason: 'stale', currentValue });
    } else {
      toApply.push({ ...edit, currentValue });
    }
  });

  return { toApply, conflicts, alreadyAppliedInFile };
}

// The apply-to-JSON transform. Deep-clones `allRecipesJson`, writes every
// edit's new_value at its fieldPath, and returns the clone — the input is
// never mutated, so callers can classify against the original and apply
// against a fresh clone without the two steps interfering.
function applyEditsToJson(allRecipesJson, editsToApply) {
  const clone = JSON.parse(JSON.stringify(allRecipesJson));
  const recipesBySlug = {};
  (clone.recipes || []).forEach((r) => { recipesBySlug[r.slug] = r; });

  editsToApply.forEach((edit) => {
    const recipe = recipesBySlug[edit.recipe_slug];
    if (!recipe) return; // classifyEdits already excludes these as conflicts
    setFieldValue(recipe, edit.field_path, edit.lang, edit.new_value);
  });

  return clone;
}

// The idempotency check. Partitions `edits` by whether `editLogRows`
// already contains a row showing this exact save was already shipped: same
// (recipe_slug, lang, field_path, new_value), WITH a commit, logged at or
// after the edit was last saved. That is the crash-recovery case this exists
// for: an earlier approve call committed and logged the edit, then died
// before flipping its status (see recipes-approve.js's ordering comment).
// Matched on content rather than `edits.id` because edit_log has no foreign
// key back to `edits` (it is meant to outlive any particular edits row).
//
// Rows that do NOT count, because they do not mean "this save shipped":
//  - rows with no commit_sha (rejections, logged since 2026-10);
//  - rows logged before the edit was last saved (history: an earlier
//    approval of the same value, e.g. publish -> unpublish -> publish, or a
//    field changed back to a value it once had).
// Counting either of those marked edits approved without committing them.
//
// `updated_at` / `created_at` are compared only when both are present; the
// approve handler always selects them.
function filterAlreadyLogged(edits, editLogRows) {
  const shipped = editLogRows.filter((row) => row.commit_sha != null);

  const needsLogging = [];
  const alreadyLogged = [];

  edits.forEach((edit) => {
    const savedAt = edit.updated_at ? new Date(edit.updated_at).getTime() : null;
    const match = shipped.find(
      (row) =>
        row.recipe_slug === edit.recipe_slug &&
        row.lang === edit.lang &&
        row.field_path === edit.field_path &&
        row.new_value === edit.new_value &&
        (savedAt === null || !row.created_at || new Date(row.created_at).getTime() >= savedAt),
    );
    if (match) alreadyLogged.push({ ...edit, commitSha: match.commit_sha });
    else needsLogging.push(edit);
  });

  return { needsLogging, alreadyLogged };
}

// The count warning shown before approve. For every recipe and target
// language touched by `edits`, compares each list's length in
// `allRecipesJson` (normally the JSON with the batch already applied) with
// English, and counts empty lines. Returns one entry per list that still
// differs or has an empty line; an empty array means nothing to warn about.
// A warning, not a block: some recipes may be fine with a different count.
function listCountWarnings(allRecipesJson, edits) {
  const recipesBySlug = {};
  (allRecipesJson.recipes || []).forEach((r) => { recipesBySlug[r.slug] = r; });

  const seen = new Set();
  const warnings = [];
  edits.forEach((edit) => {
    if (edit.lang === 'en' || edit.field_path === PUBLISHED) return;
    const pair = `${edit.recipe_slug}|${edit.lang}`;
    if (seen.has(pair)) return;
    seen.add(pair);
    const recipe = recipesBySlug[edit.recipe_slug];
    if (!recipe) return;
    LIST_FIELDS.forEach((field) => {
      const english = (recipe[field] && recipe[field].en) || [];
      const list = (recipe[field] && recipe[field][edit.lang]) || [];
      const blanks = list.filter((item) => !isFilled(item)).length;
      if (list.length !== english.length || blanks > 0) {
        warnings.push({
          slug: recipe.slug,
          title: (recipe.title && recipe.title.en) || recipe.slug,
          lang: edit.lang,
          field,
          count: list.length,
          englishCount: english.length,
          blanks,
        });
      }
    });
  });
  return warnings;
}

module.exports = { classifyEdits, applyEditsToJson, filterAlreadyLogged, listCountWarnings };
