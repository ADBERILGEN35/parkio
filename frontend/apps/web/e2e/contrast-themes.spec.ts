import { expect, test, type Locator, type Page } from '@playwright/test';
import { mockSignedInSession } from './fixtures/session';
import { fillPhotoAndPlace } from './fixtures/wizard';

/**
 * Windows contrast themes: the browser draws no shadow and gives every background and border a colour of the theme.
 * What tells a field from the page, and a chosen option from the others, has to be drawn there too. Read from
 * pictures of the edge alone: a filled icon or bolder letters are not what somebody looks for.
 */

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.addInitScript(() => localStorage.setItem('parkio.locale', 'tr'));
  await page.route((url) => url.hostname !== 'localhost', (route) => route.abort());
  await page.route('**/api/v1/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
});

/** What is drawn around the left edge of the control, at half its height. */
async function edgeOf(page: Page, control: Locator): Promise<string> {
  await page.mouse.move(0, 0);
  await control.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const box = (await control.boundingBox())!;
  const clip = { x: box.x - 6, y: box.y + box.height / 2 - 4, width: 12, height: 8 };
  return (await page.screenshot({ animations: 'disabled', caret: 'hide', clip })).toString('base64');
}

const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

for (const [name, find] of [
  ['a field', (page: Page) => page.getByLabel('E-posta')],
  ['a filled button', (page: Page) => page.getByRole('button', { name: 'Giriş yap', exact: true })],
] as const) {
  test(`${name} has an edge`, async ({ page }) => {
    await page.route('**/api/v1/auth/**', (route) =>
      route.fulfill({ status: 401, contentType: 'application/json', body: '{"code":"UNAUTHORIZED","message":"No session"}' }),
    );
    await page.goto('/login');
    const control = find(page);
    await expect(control).toBeVisible();

    const shown = await edgeOf(page, control);
    await control.evaluate((element) => (element.style.visibility = 'hidden'));
    expect(shown).not.toBe(await edgeOf(page, control));
  });
}

test('the share wizard shows what is chosen and where the keyboard is', async ({ page }) => {
  await mockSignedInSession(page);
  await page.goto('/upload');
  await fillPhotoAndPlace(page);

  const vehicle = page.getByRole('checkbox', { name: 'Sedan' });
  const card = vehicle.locator('xpath=following-sibling::span');
  await blur(page);
  const free = await edgeOf(page, card);
  await card.click();
  await blur(page);
  expect(await edgeOf(page, card)).not.toBe(free);
  await card.click();
  await blur(page);
  expect(await edgeOf(page, card)).toBe(free);

  // Tab and back: the keyboard's focus, not that of a press.
  await vehicle.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(vehicle).toBeFocused();
  expect(await edgeOf(page, card)).not.toBe(free);

  const legal = page.getByRole('radiogroup', { name: 'Yasal durum' }).getByRole('radio').first();
  const legalCard = legal.locator('xpath=following-sibling::span');
  const legalFree = await edgeOf(page, legalCard);
  await legalCard.click();
  await blur(page);
  expect(await edgeOf(page, legalCard)).not.toBe(legalFree);
});

// The profile's link stands beside the menu of a wide screen, and in the bar of a phone.
test('the link of the open page has a frame', async ({ page }) => {
  await mockSignedInSession(page);
  await page.goto('/profile');
  const profile = page.getByRole('link', { name: 'Profil', exact: true });
  await expect(profile).toHaveAttribute('aria-current', 'page');
  const open = await edgeOf(page, profile);
  await page.getByRole('link', { name: 'Yerlerim', exact: true }).click();
  await expect(profile).not.toHaveAttribute('aria-current', 'page');
  await blur(page);
  expect(await edgeOf(page, profile)).not.toBe(open);
});

test('the profile shows which part is open', async ({ page }) => {
  await mockSignedInSession(page);
  await page.goto('/profile');

  const tab = page.getByRole('tab', { name: 'Araç' });
  const closed = await edgeOf(page, tab);
  await tab.click();
  await blur(page);
  expect(await edgeOf(page, tab)).not.toBe(closed);

  await page.getByRole('tab', { name: 'Profil ve hesap' }).click();
  await blur(page);
  expect(await edgeOf(page, tab)).toBe(closed);
});
