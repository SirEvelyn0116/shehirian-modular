const { requireRole } = require('./_shared/requireRole');
const { getSql } = require('./_shared/db');
const { isListPath, parseFieldPath } = require('./_shared/fieldPath');

const TARGET_LANGS = ['fr', 'ar', 'hy'];

exports.handler = async (event, context) => {
  const gate = requireRole('translator', context);
  if (!gate.ok) {
    return { statusCode: gate.status, body: JSON.stringify({ error: gate.error }) };
  }

  let body;
  try {
    body = JSON.parse(event.body);
  } catch (e) {
    return { statusCode: 400, body: JSON.stringify({ error: 'Invalid JSON body.' }) };
  }

  const { recipeSlug, lang, fieldPath, refValue, oldValue, newValue } = body;

  if (!recipeSlug || !fieldPath || typeof newValue !== 'string') {
    return { statusCode: 400, body: JSON.stringify({ error: 'recipeSlug, fieldPath, and newValue are required.' }) };
  }
  if (!TARGET_LANGS.includes(lang)) {
    return { statusCode: 400, body: JSON.stringify({ error: `lang must be one of: ${TARGET_LANGS.join(', ')}.` }) };
  }

  // A whole-list edit ("Match English", build spec §1) carries the list as
  // JSON. Only ingredients and instructions are lists.
  const listPath = isListPath(fieldPath);
  if (listPath) {
    let list;
    try { list = JSON.parse(newValue); } catch (e) { list = null; }
    if (!Array.isArray(list) || !list.every((item) => typeof item === 'string')) {
      return { statusCode: 400, body: JSON.stringify({ error: 'A whole-list edit must be a JSON list of text lines.' }) };
    }
  } else if (newValue.trim().startsWith('[') && ['title', 'description', 'recipeCategory', 'recipeCuisine', 'recipeYield'].includes(fieldPath)) {
    // Not an error for ordinary text, only a guard against a list sent to a
    // field that isn't one.
    let parsed = null;
    try { parsed = JSON.parse(newValue); } catch (e) { parsed = null; }
    if (Array.isArray(parsed)) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Only ingredients and instructions can take a whole-list edit.' }) };
    }
  }

  const editorEmail = gate.user.email;
  const { key, index } = parseFieldPath(fieldPath);

  try {
    const sql = getSql();

    if (listPath) {
      // Item edits on this list that are still pending. The translator's own
      // were folded into the list in the editor, so they go once the list is
      // saved. Someone else's weren't, so the list save waits for them.
      const itemPattern = `${fieldPath}[%`;
      const pendingItems = await sql`
        select editor_email from edits
        where recipe_slug = ${recipeSlug} and lang = ${lang}
          and field_path like ${itemPattern} and status = 'pending'
      `;
      if (pendingItems.some((row) => row.editor_email !== editorEmail)) {
        return {
          statusCode: 409,
          body: JSON.stringify({ error: 'Someone else has pending changes on this list. They need to be approved, rejected or withdrawn first.' }),
        };
      }
    } else if (index !== null && isListPath(key)) {
      const [listEdit] = await sql`
        select id from edits
        where recipe_slug = ${recipeSlug} and lang = ${lang} and field_path = ${key} and status = 'pending'
      `;
      if (listEdit) {
        return {
          statusCode: 409,
          body: JSON.stringify({ error: 'This list has a pending whole list change. Edit that change instead of one line.' }),
        };
      }
    }
    // Upsert on (recipe_slug, lang, field_path) — re-editing the same field
    // replaces the pending value rather than creating duplicates, and always
    // resets status to 'pending' since it's a fresh, unresolved edit.
    const [edit] = await sql`
      insert into edits (recipe_slug, lang, field_path, ref_value, old_value, new_value, editor_email, status, updated_at, resolved_at, resolved_by)
      values (${recipeSlug}, ${lang}, ${fieldPath}, ${refValue ?? null}, ${oldValue ?? null}, ${newValue}, ${editorEmail}, 'pending', now(), null, null)
      on conflict (recipe_slug, lang, field_path)
      do update set
        ref_value = excluded.ref_value,
        old_value = excluded.old_value,
        new_value = excluded.new_value,
        editor_email = excluded.editor_email,
        status = 'pending',
        updated_at = now(),
        resolved_at = null,
        resolved_by = null,
        reject_reason = null
      returning *
    `;

    if (listPath) {
      // The saved list replaces this list's item rows: the translator's own
      // pending ones (folded into the list) and any rejected ones (their
      // rejection notes no longer line up once the list is reshaped). The
      // rejections stay in edit_log.
      const itemPattern = `${fieldPath}[%`;
      await sql`
        delete from edits
        where recipe_slug = ${recipeSlug} and lang = ${lang}
          and field_path like ${itemPattern} and status in ('pending', 'rejected')
      `;
    }

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(edit),
    };
  } catch (err) {
    return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
  }
};
