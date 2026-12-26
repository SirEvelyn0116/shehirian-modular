// Unit tests for "Match English": a whole-list edit that sets a language's
// ingredients or instructions to the English length in one approvable
// change, the count warning shown before approve, and the blank-line filter
// used when pages are built. Pure functions only, no database or GitHub.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isListPath,
  getFieldValue,
  setFieldValue,
} = require('../../netlify/functions/_shared/fieldPath');
const {
  classifyEdits,
  applyEditsToJson,
  listCountWarnings,
} = require('../../netlify/functions/_shared/approveLogic');
const { filledItems, filledSteps } = require('../../netlify/functions/_shared/listItems');

function fixture() {
  return {
    recipes: [
      {
        slug: 'pizza',
        title: { en: 'Pizza', fr: 'Pizza' },
        ingredients: { en: ['flour', 'water', 'salt'], fr: ['farine, eau'], ar: [] },
        instructions: { en: ['Mix.', 'Bake.'], fr: ['Mélanger.', 'Cuire.'] },
      },
    ],
  };
}

function edit(overrides) {
  return {
    id: 'e1',
    recipe_slug: 'pizza',
    lang: 'fr',
    field_path: 'ingredients',
    old_value: JSON.stringify(['farine, eau']),
    new_value: JSON.stringify(['farine', 'eau', 'sel']),
    ...overrides,
  };
}

test('only bare ingredients and instructions are whole-list paths', () => {
  assert.equal(isListPath('ingredients'), true);
  assert.equal(isListPath('instructions'), true);
  assert.equal(isListPath('ingredients[0]'), false);
  assert.equal(isListPath('title'), false);
  assert.equal(isListPath('published'), false);
});

test('a whole-list path reads as the list in JSON, and an empty or missing list as []', () => {
  const r = fixture().recipes[0];
  assert.equal(getFieldValue(r, 'ingredients', 'fr'), '["farine, eau"]');
  assert.equal(getFieldValue(r, 'ingredients', 'ar'), '[]');
  assert.equal(getFieldValue(r, 'ingredients', 'hy'), '[]');
  assert.equal(getFieldValue(r, 'ingredients[0]', 'fr'), 'farine, eau', 'item paths are unchanged');
});

test('writing a whole-list path replaces the list with a real array', () => {
  const r = fixture().recipes[0];
  setFieldValue(r, 'ingredients', 'fr', JSON.stringify(['a', 'b', 'c']));
  assert.deepEqual(r.ingredients.fr, ['a', 'b', 'c']);
  setFieldValue(r, 'instructions', 'hy', JSON.stringify(['x']));
  assert.deepEqual(r.instructions.hy, ['x']);
});

test('a list edit is clean when the live list still matches what the translator saw', () => {
  const { toApply, conflicts } = classifyEdits(fixture(), [edit()]);
  assert.equal(toApply.length, 1);
  assert.equal(conflicts.length, 0);
});

test('a list edit is a conflict when the live list changed since it was saved', () => {
  const json = fixture();
  json.recipes[0].ingredients.fr = ['farine'];
  const { toApply, conflicts } = classifyEdits(json, [edit()]);
  assert.equal(toApply.length, 0);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].reason, 'stale');
});

test('item edits on a list that a list edit in the same batch replaces are skipped as conflicts', () => {
  const item = edit({ id: 'e2', field_path: 'ingredients[0]', old_value: 'farine, eau', new_value: 'farine' });
  const otherList = edit({ id: 'e3', field_path: 'instructions[0]', old_value: 'Mélanger.', new_value: 'Bien mélanger.' });
  const { toApply, conflicts } = classifyEdits(fixture(), [item, edit(), otherList]);
  assert.deepEqual(toApply.map((e) => e.id).sort(), ['e1', 'e3']);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].id, 'e2');
  assert.equal(conflicts[0].reason, 'replaced-by-list');
});

test('applying a list edit writes the whole list and leaves other languages alone', () => {
  const out = applyEditsToJson(fixture(), [edit()]);
  assert.deepEqual(out.recipes[0].ingredients.fr, ['farine', 'eau', 'sel']);
  assert.deepEqual(out.recipes[0].ingredients.en, ['flour', 'water', 'salt']);
});

test('the count warning names each recipe and language whose lists still differ from English', () => {
  const warnings = listCountWarnings(fixture(), [edit({ field_path: 'title', new_value: 'Pizza!' })]);
  assert.deepEqual(warnings, [
    { slug: 'pizza', title: 'Pizza', lang: 'fr', field: 'ingredients', count: 1, englishCount: 3, blanks: 0 },
  ]);
});

test('the count warning is empty once the list matches English, and flags empty lines', () => {
  const matched = applyEditsToJson(fixture(), [edit()]);
  assert.deepEqual(listCountWarnings(matched, [edit()]), []);

  const withBlank = applyEditsToJson(fixture(), [edit({ new_value: JSON.stringify(['farine', ' ', 'sel']) })]);
  assert.deepEqual(listCountWarnings(withBlank, [edit()]), [
    { slug: 'pizza', title: 'Pizza', lang: 'fr', field: 'ingredients', count: 3, englishCount: 3, blanks: 1 },
  ]);
});

test('the count warning ignores English and publish requests', () => {
  const pub = edit({ lang: 'en', field_path: 'published', new_value: 'true' });
  assert.deepEqual(listCountWarnings(fixture(), [pub]), []);
});

test('the blank-line filter drops empty and space-only lines', () => {
  assert.deepEqual(filledItems(['a', '', '  ', 'b', null]), ['a', 'b']);
  assert.deepEqual(filledItems(undefined), []);
});

test('the blank-line filter keeps each step on its original number, so step photos stay put', () => {
  assert.deepEqual(filledSteps(['Mix.', '', 'Bake.']), [
    { text: 'Mix.', index: 0 },
    { text: 'Bake.', index: 2 },
  ]);
});
