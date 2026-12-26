// "Match English": reshaping a language's ingredient or step list to the
// English length, saving it as one change, and the approver's view of it.
// The fixture's pilaf has 3 English ingredients, 1 French, none in Arabic
// and 4 in Armenian.
const { test, expect, seedEdit } = require('./fixtures');

async function openPilaf(page, langLabel) {
  await page.getByRole('button', { name: 'Expand all' }).click();
  await page.locator('button.recipe-picker-item', { hasText: 'Fixture Pilaf' }).click();
  await expect(page.locator('.recipe-replica-columns')).toBeVisible();
  await page.locator('.recipe-replica-lang-tabs .view-tab', { hasText: langLabel }).click();
}

const ingredients = (page) => page.locator('.recipe-replica-column-wrap .recipe-ingredients-section');
const boxes = (page) => ingredients(page).locator('ul.match-english-list > li .editable-field');

test('Match English gives French the English number of ingredient boxes and saves them as one change', async ({
  openAdminAs,
  db,
}) => {
  const page = await openAdminAs('translator');
  await openPilaf(page, 'French');

  await expect(ingredients(page).locator('.match-english-count')).toHaveText('French has 1 ingredient, English has 3.');
  await ingredients(page).getByRole('button', { name: 'Match English' }).click();

  await expect(boxes(page)).toHaveCount(3);
  await expect(boxes(page).nth(0)).toHaveText('1 tasse de grain test');
  await expect(boxes(page).nth(1)).toHaveText('(empty)');
  await expect(ingredients(page).locator('.match-english-count')).toHaveCount(0);

  await boxes(page).nth(1).click();
  await page.locator('.editable-field-input').fill('2 tasses de bouillon test');
  await page.keyboard.press('Enter');
  await boxes(page).nth(2).click();
  await page.locator('.editable-field-input').fill('1 c. à soupe de beurre test');
  await page.keyboard.press('Enter');

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.pending-count-badge')).toHaveText('1 pending edit');

  const rows = await db`select * from edits`;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ recipe_slug: 'fixture-pilaf', lang: 'fr', field_path: 'ingredients' });
  expect(JSON.parse(rows[0].new_value)).toEqual([
    '1 tasse de grain test',
    '2 tasses de bouillon test',
    '1 c. à soupe de beurre test',
  ]);
  expect(JSON.parse(rows[0].old_value)).toEqual(['1 tasse de grain test']);

  // Coming back to the recipe shows the saved list, not the old single box.
  // (The list stays expanded after Back, so there's no Expand all to press.)
  await page.getByRole('button', { name: /Back to recipes/ }).click();
  await page.locator('button.recipe-picker-item', { hasText: 'Fixture Pilaf' }).click();
  await page.locator('.recipe-replica-lang-tabs .view-tab', { hasText: 'French' }).click();
  await expect(boxes(page)).toHaveCount(3);
  await expect(boxes(page).nth(2)).toHaveText('1 c. à soupe de beurre test');
});

test('extra lines past the English count are marked for removal, and Undo puts the list back', async ({
  openAdminAs,
}) => {
  const page = await openAdminAs('translator');
  await openPilaf(page, 'Armenian');

  await expect(ingredients(page).locator('.match-english-count')).toHaveText(
    'Armenian has 4 ingredients, English has 3.',
  );
  await ingredients(page).getByRole('button', { name: 'Match English' }).click();
  await expect(boxes(page)).toHaveCount(3);
  await expect(ingredients(page).locator('.match-english-removed li')).toHaveText(['աղ']);
  await expect(ingredients(page).locator('.match-english-removed')).toContainText('will be removed');

  await ingredients(page).getByRole('button', { name: 'Undo Match English' }).click();
  await expect(ingredients(page).locator('.match-english-removed')).toHaveCount(0);
  await expect(ingredients(page).locator('li .editable-field')).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('Match English works for a language with no ingredients at all', async ({ openAdminAs }) => {
  const page = await openAdminAs('translator');
  await openPilaf(page, 'Arabic');
  await expect(ingredients(page).locator('.match-english-count')).toHaveText(
    'Arabic has 0 ingredients, English has 3.',
  );
  await ingredients(page).getByRole('button', { name: 'Match English' }).click();
  await expect(boxes(page)).toHaveCount(3);
  await expect(boxes(page).first()).toHaveText('(empty)');
});

test('a list that already matches English shows no Match English button', async ({ openAdminAs }) => {
  const page = await openAdminAs('translator');
  await page.getByRole('button', { name: 'Expand all' }).click();
  await page.locator('button.recipe-picker-item', { hasText: 'Fixture Lentil Soup' }).click();
  await expect(page.locator('.recipe-replica-columns')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Match English' })).toHaveCount(0);
});

test('the approver sees a whole-list change as old and new lists', async ({ openAdminAs, db }) => {
  await seedEdit(db, {
    slug: 'fixture-pilaf',
    lang: 'fr',
    fieldPath: 'ingredients',
    oldValue: JSON.stringify(['1 tasse de grain test']),
    newValue: JSON.stringify(['1 tasse de grain test', '2 tasses de bouillon', '1 c. à soupe de beurre']),
  });
  const page = await openAdminAs('approver');
  await page.locator('.recipes-mode-tabs .view-tab', { hasText: 'Review' }).click();
  const row = page.locator('.recipe-approval-view tbody tr');
  await expect(row).toHaveCount(1);
  await expect(row.locator('.key-cell')).toHaveText('Ingredients (whole list)');
  await expect(row.locator('.val-list-old li')).toHaveCount(1);
  await expect(row.locator('.val-list-new li')).toHaveCount(3);
  await expect(row.locator('.val-list-count')).toHaveText('1 → 3 lines, English has 3');
});

test('the approve confirm panel warns when a recipe in the batch still differs from English', async ({
  openAdminAs,
  db,
}) => {
  await seedEdit(db, {
    slug: 'fixture-pilaf',
    lang: 'fr',
    fieldPath: 'title',
    oldValue: 'Pilaf test',
    newValue: 'Pilaf',
  });
  const page = await openAdminAs('approver');
  await page.locator('.recipes-mode-tabs .view-tab', { hasText: 'Review' }).click();
  await page.locator('.recipe-approval-approve-btn').click();
  const warning = page.locator('.recipe-approve-count-warning');
  await expect(warning).toContainText("These lists still don't match English");
  await expect(warning.locator('li')).toHaveText(['Fixture Pilaf, French: 1 ingredient, English has 3']);
  await expect(page.locator('.recipe-approve-confirm-yes')).toBeEnabled();
});
