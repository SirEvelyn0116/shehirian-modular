// fieldPath grammar (build spec §1): scalar fields are bare names; array
// items are 'key[index]'. Mirrors recipes-app/src/fieldUtils.js's frontend
// version — same grammar, read side, backend copy since functions and the
// React app don't share a module boundary.
function parseFieldPath(fieldPath) {
  const m = fieldPath.match(/^(\w+)\[(\d+)\]$/);
  if (m) return { key: m[1], index: Number(m[2]) };
  return { key: fieldPath, index: null };
}

// 'published' is the one non-text field that travels through the edits
// pipeline (queued publish/unpublish requests — see recipes-publish.js).
// In the JSON it's a real boolean per language; in the edits table every
// value is text. So it reads as the string 'true'/'false' (missing counts
// as 'false', same default as generate-index.js's isRecipePublished) and
// writes back as a boolean — that keeps classifyEdits' plain string
// comparison working unchanged for it.
const PUBLISHED = 'published';

// Whole-list paths ("Match English"): a bare `ingredients` or
// `instructions`, with no index, stands for the language's entire list. Its
// value travels through the edits table as the list in JSON, so the same
// string comparison guards it against stale writes. Item paths
// (`ingredients[2]`) are unchanged. See build spec §1.
const LIST_FIELDS = ['ingredients', 'instructions'];
const isListPath = (fieldPath) => LIST_FIELDS.includes(fieldPath);

function getFieldValue(recipe, fieldPath, lang) {
  if (fieldPath === PUBLISHED) {
    return String(!!(recipe.published && recipe.published[lang] === true));
  }
  if (isListPath(fieldPath)) {
    const list = recipe[fieldPath] && recipe[fieldPath][lang];
    return JSON.stringify(Array.isArray(list) ? list : []);
  }
  const { key, index } = parseFieldPath(fieldPath);
  const field = recipe[key];
  if (!field) return '';
  if (index !== null) return (field[lang] && field[lang][index]) ?? '';
  return field[lang] ?? '';
}

// Write side, added for Phase 5's approve action. Mutates `recipe` in
// place — callers that need immutability (approveLogic.js's
// applyEditsToJson) deep-clone first, same pattern as the frontend's
// applyCurrentEdits in fieldUtils.js.
function setFieldValue(recipe, fieldPath, lang, value) {
  if (fieldPath === PUBLISHED) {
    if (!recipe.published) recipe.published = {};
    recipe.published[lang] = value === true || value === 'true';
    return;
  }
  if (isListPath(fieldPath)) {
    if (!recipe[fieldPath]) recipe[fieldPath] = {};
    recipe[fieldPath][lang] = JSON.parse(value);
    return;
  }
  const { key, index } = parseFieldPath(fieldPath);
  if (!recipe[key]) recipe[key] = {};
  if (index !== null) {
    if (!recipe[key][lang]) recipe[key][lang] = [];
    recipe[key][lang][index] = value;
  } else {
    recipe[key][lang] = value;
  }
}

module.exports = { PUBLISHED, LIST_FIELDS, isListPath, parseFieldPath, getFieldValue, setFieldValue };
