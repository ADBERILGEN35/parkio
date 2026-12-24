import { expect, test, type Page } from '@playwright/test';
import { E2E_PASSWORD } from './fixtures/credentials';
import { testPhotoFile } from './fixtures/photo';
import { mockSignedInSession } from './fixtures/session';
import { fillPhotoAndPlace } from './fixtures/wizard';

/**
 * Enter held for too long, as with a tremor: one press does one thing, also when the keyboard has gone on to the next
 * control meanwhile. Holding goes on where it means something.
 */

/** Holds Enter for a second or longer; a keyboard repeats it about 30 times a second. */
async function holdEnter(page: Page, seconds = 1) {
  for (let times = 0; times < seconds * 30; times += 1) {
    await page.keyboard.down('Enter');
    await page.waitForTimeout(33);
  }
  await page.keyboard.up('Enter');
}

const answer = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('parkio.locale', 'tr'));
  await page.route((url) => url.hostname !== 'localhost', (route) => route.abort());
  await page.route('**/api/v1/**', (route) => route.fulfill(answer([])));
});

test.describe('in Smart Return', () => {
  let settings: Record<string, unknown>;
  let plans: number;

  test.beforeEach(async ({ page }) => {
    settings = {
      enabled: true,
      homeLatitude: 38.4237,
      homeLongitude: 27.1428,
      homeLabel: 'Konak',
      defaultReturnTime: '23:59:00',
      reminderLeadMinutes: 15,
      lastPromptDate: null,
      todayStatus: 'UNKNOWN',
      todayExpectedReturnAt: null,
      todayReturnCheckCompletedAt: null,
      todayNotificationSentAt: null,
      todayDate: null,
    };
    plans = 0;
    // The usual time is still to come today.
    await page.clock.setFixedTime(new Date('2026-12-24T09:00:00Z'));
    await mockSignedInSession(page);
    await page.route('**/api/v1/users/me/smart-return**', (route) => route.fulfill(answer(settings)));
    await page.route('**/api/v1/users/me/smart-return/today/left-by-car', (route) => {
      plans += 1;
      const { expectedReturnAt } = route.request().postDataJSON() as { expectedReturnAt: string };
      settings = { ...settings, todayStatus: 'LEFT_BY_CAR', todayExpectedReturnAt: expectedReturnAt };
      return route.fulfill(answer(settings));
    });
    await page.goto('/profile?section=smart-return');
    await expect(button(page, 'Evet, araç kullanıyorum')).toBeFocused();
  });

  test('stores no plan that nobody has looked at', async ({ page }) => {
    await holdEnter(page);
    await expect(page.getByLabel('Beklenen dönüş saati')).toBeFocused();
    expect(plans).toBe(0);

    // A press of its own stores it, once, and stays with the view that the answer brings.
    await holdEnter(page);
    await expect(button(page, 'Düzenle')).toBeFocused();
    expect(plans).toBe(1);
  });

  test('chooses a place from the list and leaves it at that', async ({ page }) => {
    let searches = 0;
    await page.route('**/api/v1/geocoding/search**', (route) => {
      searches += 1;
      const place = { id: 'alsancak', displayName: 'Alsancak, Konak, İzmir', lat: 38.438, lng: 27.141 };
      return route.fulfill(answer({ degraded: false, results: [{ ...place, primary: 'Alsancak', secondary: 'Konak, İzmir' }] }));
    });
    await button(page, 'Akıllı Dönüş ayarları').press('Enter');
    await button(page, 'Değiştir').press('Enter');
    const home = page.getByRole('combobox', { name: 'Ev alanı' });
    await home.fill('Alsancak');
    await expect(page.getByRole('option', { name: /Alsancak/ })).toBeVisible();
    await home.press('ArrowDown');
    const asked = searches;

    await holdEnter(page);

    await expect(button(page, 'Değiştir')).toBeFocused();
    await expect(home).toHaveCount(0);
    expect(searches).toBe(asked);
  });
});

test('removes a photo and opens no file window after it', async ({ page }) => {
  await mockSignedInSession(page);
  await page.goto('/upload');
  let fileWindows = 0;
  page.on('filechooser', () => (fileWindows += 1));
  await page.locator('input[type="file"]').setInputFiles(testPhotoFile());
  await expect(page.getByText('Yüklemeye hazır')).toBeVisible();
  await page.getByRole('button', { name: /Kaldır$/ }).focus();

  await holdEnter(page);

  await expect(page.getByRole('button', { name: /^Bir fotoğraf sürükleyip bırakın/ })).toBeFocused();
  expect(fileWindows).toBe(0);
  await page.keyboard.press('Enter');
  await expect.poll(() => fileWindows).toBe(1);
});

test('sends one sign-in, though the refusal comes while the key is down', async ({ page }) => {
  let signIns = 0;
  const refusal = { code: 'UNAUTHORIZED', message: 'boom', traceId: 'e2e-held-enter' };
  await page.route('**/api/v1/**', (route) => route.fulfill(answer(refusal, 401)));
  await page.route('**/api/v1/auth/login', (route) => {
    signIns += 1;
    return route.fulfill(answer({ ...refusal, code: 'INVALID_CREDENTIALS' }, 401));
  });
  await page.goto('/login');
  await page.getByLabel('E-posta').fill('driver@example.test');
  await page.getByLabel('Şifre', { exact: true }).fill(E2E_PASSWORD);

  await holdEnter(page);

  await expect(page.getByRole('alert')).toBeVisible();
  expect(signIns).toBe(1);
});

test('goes on writing lines in a text area, but only where it was pressed', async ({ page }) => {
  await mockSignedInSession(page);
  await page.goto('/upload');
  await fillPhotoAndPlace(page);
  const description = page.getByLabel('Açıklama (isteğe bağlı)');
  await description.focus();
  await holdEnter(page);
  await expect(description).toHaveValue(/^\n{10,}$/);

  // "Continue" refuses the text and leads back to it.
  const tooLong = 'a'.repeat(1001);
  await description.fill(tooLong);
  await button(page, 'Devam et').focus();
  await holdEnter(page);
  await expect(description).toBeFocused();
  await expect(description).toHaveValue(tooLong);
});

test('goes on zooming the map', async ({ page }) => {
  await page.route('**/api/v1/parking/sessions/active', (route) => route.fulfill({ status: 204 }));
  await mockSignedInSession(page);
  await page.goto('/map');
  const zoomIn = button(page, 'Yakınlaştır');
  // Not the distance on the map: a slow machine draws nothing of it until the key is up.
  const presses = await zoomIn.evaluateHandle((element) => {
    const seen = { count: 0 };
    element.addEventListener('click', () => (seen.count += 1));
    return seen;
  });
  await zoomIn.focus();

  await holdEnter(page);

  expect(await presses.evaluate(({ count }) => count)).toBeGreaterThan(10);
});
