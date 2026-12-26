// "Match English": a translator saves a whole ingredient or step list as one
// edit (field path `ingredients` or `instructions`, value = the list as
// JSON), and an approver ships it in one commit. The fixture's pilaf has 3
// English ingredients, 1 French, none in Arabic and 4 in Armenian.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { useApiServer } = require('./helpers');

const ctx = useApiServer();

const save = (body, as = 'translator') => ctx.request('POST', '/api/edits', { as, body });
const approve = (body) => ctx.request('POST', '/api/recipes/approve', { as: 'approver', body });
const committedRecipe = (slug) => JSON.parse(ctx.services.state.content).recipes.find((r) => r.slug === slug);

const FR_NOW = ['1 tasse de grain test'];
const FR_MATCHED = ['1 tasse de grain test', '2 tasses de bouillon test', '1 c. à soupe de beurre test'];

const listSave = (overrides = {}) =>
  save({
    recipeSlug: 'fixture-pilaf',
    lang: 'fr',
    fieldPath: 'ingredients',
    oldValue: JSON.stringify(FR_NOW),
    newValue: JSON.stringify(FR_MATCHED),
    ...overrides,
  });

describe('saving a whole list', () => {
  test('stores one pending edit holding the whole list', async () => {
    const res = await listSave();
    assert.equal(res.status, 200, res.text);
    const rows = await ctx.rows('edits');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].field_path, 'ingredients');
    assert.deepEqual(JSON.parse(rows[0].new_value), FR_MATCHED);
    assert.equal(rows[0].status, 'pending');
  });

  for (const [name, overrides] of [
    ['a value that is not a JSON list', { newValue: 'farine' }],
    ['a list with something other than text in it', { newValue: JSON.stringify(['a', 3]) }],
    ['a whole-list edit of a field that is not a list', { fieldPath: 'title', newValue: JSON.stringify(['x']) }],
  ]) {
    test(`refuses ${name}`, async () => {
      const res = await listSave(overrides);
      assert.equal(res.status, 400, res.text);
      assert.equal((await ctx.rows('edits')).length, 0);
    });
  }

  test("folds the translator's own pending item edits on that list into the list edit", async () => {
    await ctx.seedEdit({ slug: 'fixture-pilaf', fieldPath: 'ingredients[0]', newValue: 'Un essai' });
    await ctx.seedEdit({ slug: 'fixture-pilaf', fieldPath: 'instructions[0]', newValue: 'Autre liste' });
    await ctx.seedEdit({ slug: 'fixture-pilaf', lang: 'ar', fieldPath: 'ingredients[0]', newValue: 'لغة أخرى' });
    const res = await listSave();
    assert.equal(res.status, 200, res.text);
    const paths = (await ctx.rows('edits')).map((r) => `${r.lang} ${r.field_path}`).sort();
    assert.deepEqual(paths, ['ar ingredients[0]', 'fr ingredients', 'fr instructions[0]']);
  });

  test("refuses while someone else has a pending item edit on that list, and changes nothing", async () => {
    await ctx.seedEdit({
      slug: 'fixture-pilaf',
      fieldPath: 'ingredients[0]',
      newValue: 'Le leur',
      editor: 'translator2@example.test',
    });
    const res = await listSave();
    assert.equal(res.status, 409, res.text);
    assert.match(res.json.error, /someone else/i);
    const rows = await ctx.rows('edits');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].field_path, 'ingredients[0]');
  });

  test('refuses an item edit on a list that has a pending whole-list edit', async () => {
    await listSave();
    const res = await save({
      recipeSlug: 'fixture-pilaf',
      lang: 'fr',
      fieldPath: 'ingredients[0]',
      newValue: 'Encore',
    });
    assert.equal(res.status, 409, res.text);
    assert.match(res.json.error, /whole list/i);
    assert.equal((await ctx.rows('edits')).length, 1);
  });

  test('a whole-list edit can fill a language that has no items at all', async () => {
    const res = await listSave({ lang: 'ar', oldValue: '[]', newValue: JSON.stringify(['كوب', 'كوبان', 'ملعقة']) });
    assert.equal(res.status, 200, res.text);
  });
});

describe('reviewing and approving a whole list', () => {
  test('the review queue shows the live list, the proposed list and the English count', async () => {
    await listSave();
    const res = await ctx.request('GET', '/api/recipes/preview', { as: 'approver' });
    assert.equal(res.status, 200, res.text);
    const [e] = res.json.recipes.find((g) => g.slug === 'fixture-pilaf').edits;
    assert.equal(e.fieldPath, 'ingredients');
    assert.deepEqual(JSON.parse(e.oldValue), FR_NOW);
    assert.deepEqual(JSON.parse(e.newValue), FR_MATCHED);
    assert.equal(e.englishCount, 3);
  });

  test('a dry run warns about lists in the batch that still differ from English', async () => {
    const t = await ctx.seedEdit({ slug: 'fixture-pilaf', fieldPath: 'title', newValue: 'Pilaf' });
    const res = await approve({ editIds: [t.id], dryRun: true });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.json.countWarnings, [
      {
        slug: 'fixture-pilaf',
        title: 'Fixture Pilaf',
        lang: 'fr',
        field: 'ingredients',
        count: 1,
        englishCount: 3,
        blanks: 0,
      },
    ]);
  });

  test('a dry run has no warning once the list edit in the batch matches English', async () => {
    await listSave();
    const [row] = await ctx.rows('edits');
    const res = await approve({ editIds: [row.id], dryRun: true });
    assert.deepEqual(res.json.countWarnings, []);
  });

  test('approving writes the whole list in one commit and logs it once', async () => {
    await listSave();
    const [row] = await ctx.rows('edits');
    const res = await approve({ editIds: [row.id], confirmed: true });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.committed, true);
    const pilaf = committedRecipe('fixture-pilaf');
    assert.deepEqual(pilaf.ingredients.fr, FR_MATCHED);
    assert.deepEqual(pilaf.ingredients.en, ['1 cup test grain', '2 cups test broth', '1 tbsp test butter']);
    const log = await ctx.rows('edit_log');
    assert.equal(log.length, 1);
    assert.equal(log[0].field_path, 'ingredients');
  });

  test('approving a shorter list removes the extra lines', async () => {
    const hyNow = ['1 բաժակ հացահատիկ', '2 բաժակ արգանակ', '1 ճ.գ. կարագ', 'աղ'];
    await listSave({ lang: 'hy', oldValue: JSON.stringify(hyNow), newValue: JSON.stringify(hyNow.slice(0, 3)) });
    const [row] = await ctx.rows('edits');
    await approve({ editIds: [row.id], confirmed: true });
    assert.deepEqual(committedRecipe('fixture-pilaf').ingredients.hy, hyNow.slice(0, 3));
  });

  test('a list edit whose live list changed since it was saved is skipped as a conflict', async () => {
    await listSave({ oldValue: JSON.stringify(['something else']) });
    const [row] = await ctx.rows('edits');
    const res = await approve({ editIds: [row.id], confirmed: true });
    assert.equal(res.json.committed, false);
    assert.equal(res.json.totalConflicts, 1);
    assert.equal(ctx.services.state.commits.length, 0);
  });
});
