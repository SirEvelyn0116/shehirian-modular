// Per-recipe links: /admin/?recipe=<slug>&lang=<code> open that recipe's
// editor in that language. Laurence's Daily Planner tasks use these links,
// often from a phone where he has to sign in first.
const { test, expect, USERS } = require('./fixtures');

const LINK = '/admin/?recipe=fixture-lentil-soup&lang=fr';
const editable = (page) => page.locator('.recipe-replica-column-wrap .recipe-replica-column');
const activeLang = (page) => page.locator('.recipe-replica-lang-tabs .view-tab.active');

async function signInFirst(page, role) {
  await page.addInitScript((identity) => {
    globalThis.__TEST_IDENTITY__ = identity;
  }, USERS[role]);
}

test('a signed-in translator following a recipe link lands on that recipe in French', async ({ page }) => {
  await signInFirst(page, 'translator');
  await page.goto(LINK);
  await expect(page.locator('#view-recipes')).toBeVisible();
  await expect(activeLang(page)).toHaveText('French');
  await expect(editable(page).locator('.recipe-replica-title .editable-field')).toHaveText('Soupe test aux lentilles');
});

test('the recipe link still opens the recipe after signing in on the page', async ({ page }) => {
  await page.goto(LINK);
  await expect(page.locator('#translator-ui')).toBeHidden();

  // The visitor signs in through the Identity modal; the page does not reload.
  await page.evaluate((identity) => globalThis.__testSignIn(identity), USERS.both);

  await expect(page.locator('#view-recipes')).toBeVisible();
  await expect(activeLang(page)).toHaveText('French');
  await expect(editable(page).locator('.recipe-replica-title .editable-field')).toHaveText('Soupe test aux lentilles');
  expect(new URL(page.url()).search).toBe('?recipe=fixture-lentil-soup&lang=fr');
});

test('switching language updates the link, and Back returns to the list and clears it', async ({ page }) => {
  await signInFirst(page, 'translator');
  await page.goto(LINK);
  await expect(activeLang(page)).toHaveText('French');

  await page.locator('.recipe-replica-lang-tabs .view-tab', { hasText: 'Arabic' }).click();
  await expect(page).toHaveURL(/\?recipe=fixture-lentil-soup&lang=ar$/);

  await page.getByRole('button', { name: /Back to recipes/ }).click();
  await expect(page.locator('.recipe-replica-columns')).toHaveCount(0);
  await expect(page.locator('.recipe-list-total')).toContainText('2 recipes');
  expect(new URL(page.url()).search).toBe('');
});

test('an approver-only account following a recipe link sees the list, not an error', async ({ page }) => {
  await signInFirst(page, 'approver');
  await page.goto(LINK);
  await expect(page.locator('#view-recipes')).toBeVisible();
  await expect(page.locator('.recipe-list-total')).toContainText('2 recipes');
  await expect(page.locator('.recipe-replica-columns')).toHaveCount(0);
});
