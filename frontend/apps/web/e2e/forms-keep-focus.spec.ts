import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { E2E_PASSWORD } from './fixtures/credentials';
import { testPhotoFile } from './fixtures/photo';
import { mockSignedInSession } from './fixtures/session';
import { fillDetails, fillPhotoAndPlace } from './fixtures/wizard';

/**
 * Where the keyboard is while a form waits for its answer, after it, and when a control gives way to another one:
 * with the keys, the frames and the file window of a browser.
 */

const refusal = { code: 'INTERNAL_ERROR', message: 'boom', traceId: 'e2e-forms-keep-focus' };

/** Keeps the requests of one call waiting until the test refuses them. */
async function holdCall(page: Page, method: string, path: string, status = 500, body: object = refusal) {
  const waiting: Route[] = [];
  const call = {
    requests: 0,
    /** The page shows that it waits before its request has arrived here. */
    refuse: async () => {
      await expect.poll(() => waiting.length).toBeGreaterThan(0);
      await waiting.shift()!.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    },
  };
  await page.route(`**/api/v1${path}`, (route) => {
    if (route.request().method() !== method) return route.fallback();
    call.requests += 1;
    waiting.push(route);
  });
  return call;
}

async function openPage(page: Page, path: string) {
  await page.addInitScript(() => localStorage.setItem('parkio.locale', 'tr'));
  await page.route((url) => url.hostname !== 'localhost', (route) => route.abort());
  await page.goto(path);
}

/** Looks at the focus in every frame from now on; the answer tells whether it was ever anywhere else. */
async function watchFocusOn(control: Locator) {
  await expect(control).toBeFocused();
  const watch = await control.evaluateHandle((element) => {
    const watched = { elsewhere: '' };
    const look = () => {
      const active = document.activeElement;
      if (active !== element && !watched.elsewhere) watched.elsewhere = active?.outerHTML.slice(0, 80) ?? 'nothing';
      requestAnimationFrame(look);
    };
    look();
    return watched;
  });
  return () => watch.evaluate((watched) => watched.elsewhere);
}

test('a refused save leaves the keyboard in the field, and on the button that was pressed', async ({ page }) => {
  await page.route('**/api/v1/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await mockSignedInSession(page);
  const saves = await holdCall(page, 'PATCH', '/users/me');
  await openPage(page, '/profile');

  const city = page.getByRole('textbox', { name: /^Şehir/ });
  await city.fill('Aydın');
  const leftField = await watchFocusOn(city);
  await page.keyboard.press('Enter');
  const saving = page.getByRole('button', { name: 'Kaydediliyor…' });
  await expect(saving).toHaveAttribute('aria-busy', 'true');
  // Enter in the field presses the form's button, which is busy.
  await page.keyboard.press('Enter');
  await saves.refuse();
  const save = page.getByRole('button', { name: 'Profili kaydet' });
  await expect(save).toBeVisible();
  expect(await leftField()).toBe('');
  expect(saves.requests).toBe(1);

  await save.focus();
  const leftButton = await watchFocusOn(save);
  await page.keyboard.press('Enter');
  await expect(saving).toBeFocused();
  await page.keyboard.press('Enter');
  await saves.refuse();
  await expect(save).toBeVisible();
  expect(await leftButton()).toBe('');
  expect(saves.requests).toBe(2);

  // Ready to be sent again, from where the keyboard is.
  await page.keyboard.press('Enter');
  await saves.refuse();
  await expect(save).toBeVisible();
  expect(saves.requests).toBe(3);
});

test('a refused sign-in leaves the keyboard on the button', async ({ page }) => {
  await page.route('**/api/v1/**', (route) =>
    route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ ...refusal, code: 'UNAUTHORIZED' }) }),
  );
  const signIns = await holdCall(page, 'POST', '/auth/login', 401, { ...refusal, code: 'INVALID_CREDENTIALS' });
  await openPage(page, '/login');

  await page.getByLabel('E-posta').fill('driver@example.test');
  await page.getByLabel('Şifre', { exact: true }).fill(E2E_PASSWORD);
  const signIn = page.getByRole('button', { name: 'Giriş yap', exact: true });
  await signIn.focus();
  const left = await watchFocusOn(signIn);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Giriş yapılıyor…' })).toHaveAttribute('aria-busy', 'true');
  await signIns.refuse();

  await expect(page.getByRole('alert')).toBeVisible();
  await expect(signIn).toBeFocused();
  expect(await left()).toBe('');
  expect(signIns.requests).toBe(1);
});

test('a refused share leaves the keyboard on the button', async ({ page }) => {
  await page.route('**/api/v1/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await mockSignedInSession(page);
  const uploads = await holdCall(page, 'POST', '/media/upload');
  await openPage(page, '/upload');
  await fillPhotoAndPlace(page);
  await fillDetails(page);

  const share = page.getByRole('button', { name: 'Paylaş', exact: true });
  await share.focus();
  const left = await watchFocusOn(share);
  await page.keyboard.press('Enter');
  await expect.poll(() => uploads.requests).toBe(1);
  await page.keyboard.press('Enter');
  await uploads.refuse();

  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(share).toBeFocused();
  expect(await left()).toBe('');
  expect(uploads.requests).toBe(1);
});

test('the chosen photo takes the keyboard over from the drop zone, and gives it back', async ({ page }) => {
  await page.route('**/api/v1/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await mockSignedInSession(page);
  await openPage(page, '/upload');

  const dropZone = page.getByRole('button', { name: /^Bir fotoğraf sürükleyip bırakın/ });
  const fileWindow = page.waitForEvent('filechooser');
  await dropZone.press('Enter');
  await (await fileWindow).setFiles(testPhotoFile());

  const remove = page.getByRole('button', { name: /Kaldır$/ });
  await expect(remove).toBeFocused();
  await expect(page.getByRole('status').filter({ hasText: 'Yüklemeye hazır' })).toHaveCount(1);
  await remove.press('Enter');
  await expect(dropZone).toBeFocused();
});

test('each view of Smart Return hands the keyboard to the next one', async ({ page }) => {
  await page.route('**/api/v1/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await mockSignedInSession(page);
  const settings = {
    enabled: true,
    homeLatitude: 38.4237,
    homeLongitude: 27.1428,
    homeLabel: 'Konak',
    defaultReturnTime: '18:30:00',
    reminderLeadMinutes: 15,
    lastPromptDate: null,
    todayStatus: 'UNKNOWN',
    todayExpectedReturnAt: null,
    todayReturnCheckCompletedAt: null,
    todayNotificationSentAt: null,
    todayDate: null,
  };
  await page.route('**/api/v1/users/me/smart-return', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(settings) }),
  );
  await openPage(page, '/profile?section=smart-return');
  const button = (name: string) => page.getByRole('button', { name, exact: true });

  // The link itself puts the keyboard on the first action, a moment after the card is there.
  await expect(button('Evet, araç kullanıyorum')).toBeFocused();
  await button('Evet, araç kullanıyorum').press('Enter');
  await expect(page.getByLabel('Beklenen dönüş saati')).toBeFocused();
  await button('İptal').press('Enter');
  await expect(button('Evet, araç kullanıyorum')).toBeFocused();

  await button('Akıllı Dönüş ayarları').press('Enter');
  await button('Değiştir').press('Enter');
  await expect(page.getByRole('combobox', { name: 'Ev alanı' })).toBeFocused();
  await button('İptal').press('Enter');
  await expect(button('Değiştir')).toBeFocused();
});
