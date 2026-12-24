import { expect, test, type Page, type Route } from '@playwright/test';
import { E2E_NEW_PASSWORD, E2E_PASSWORD } from './fixtures/credentials';
import { createTestPng, testPhotoFile } from './fixtures/photo';

/**
 * The share form with the keyboard, with the texts a screen reader gets, at the user's position and
 * over a session that ends. Runs on desktop and at 360 px, in Turkish, the app's first language.
 */

const MEDIA_ID = '0b8f6c3a-0000-0000-0000-000000000011';
const SPOT_ID = '0b8f6c3a-0000-0000-0000-000000000010';

const member = (name: string, id: string) => ({
  id,
  email: `${name}@example.test`,
  status: 'ACTIVE',
  roles: ['USER'],
});
const FIRST = member('first', '6f9619ff-8b86-4d01-b42d-00cf4fc964ff');
const SECOND = member('second', '6f9619ff-8b86-4d01-b42d-00cf4fc96400');

interface Backend {
  /** Whose session the refresh cookie holds; null answers the refresh and every write with 401. */
  signedIn: typeof FIRST | null;
  uploads: number;
  created: Record<string, unknown>[];
}

async function installBackend(
  page: Page,
  backend: Backend = { signedIn: FIRST, uploads: 0, created: [] },
): Promise<Backend> {
  // Chosen for the signed-out sign-in page too, which would otherwise take the browser's English.
  await page.addInitScript(() => localStorage.setItem('parkio.locale', 'tr'));
  await page.route(/openstreetmap\.org|api\.maptiler\.com|fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '');
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    const refused = () => json({ code: 'UNAUTHORIZED', message: 'No session', traceId: 'e2e-share-wizard' }, 401);
    const session = () =>
      json({
        accessToken: 'access-user',
        tokenType: 'Bearer',
        accessTokenExpiresAt: '2999-01-01T00:00:00Z',
        refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
        user: backend.signedIn,
      });

    if (method === 'POST' && path === '/auth/login') {
      const { email } = request.postDataJSON() as { email: string };
      backend.signedIn = email === SECOND.email ? SECOND : FIRST;
      return session();
    }
    if (method === 'POST' && (path === '/auth/logout' || path === '/auth/logout-all')) {
      backend.signedIn = null;
      return route.fulfill({ status: 204 });
    }
    if (!backend.signedIn) return refused();
    if (method === 'POST' && path === '/auth/refresh-token') return session();
    if (method === 'GET' && path === '/auth/me') return json(backend.signedIn);
    if (method === 'POST' && path === '/auth/change-password') {
      backend.signedIn = null;
      return route.fulfill({ status: 204 });
    }
    if (method === 'GET' && path === '/notifications/me/unread-count') return json({ count: 0 });
    if (method === 'POST' && path === '/media/upload') {
      backend.uploads += 1;
      return json({ mediaId: MEDIA_ID, status: 'READY', contentType: 'image/jpeg', fileSize: 1024, claimedRegion: null });
    }
    if (method === 'POST' && path === '/parking/spots') {
      const body = request.postDataJSON() as Record<string, unknown>;
      backend.created.push(body);
      return json({ ...body, id: SPOT_ID, ownerUserId: FIRST.id, status: 'ACTIVE' }, 201);
    }
    return json([]);
  });
  return backend;
}

async function openWizard(page: Page) {
  await page.goto('/upload');
  await expect(page.getByRole('progressbar')).toBeVisible();
}

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const next = (page: Page) => page.getByRole('button', { name: 'Devam et' });

/** "Continue" as a keyboard user presses it. */
async function pressNext(page: Page) {
  await next(page).focus();
  await page.keyboard.press('Enter');
}

async function choosePhoto(page: Page) {
  await page.locator('input[type="file"]').setInputFiles(testPhotoFile('spot'));
  await expect(page.getByText('Yüklemeye hazır')).toBeVisible();
}

async function expectNoSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
}

/** The focus is on the control and the user can see where. */
async function expectFocusInView(locator: ReturnType<Page['locator']>) {
  await expect(locator).toBeFocused();
  await expect(locator).toBeInViewport();
}

test('a keyboard user is led to each refused field, hears why, and shares at the browser position', async ({ page, context }) => {
  const backend = await installBackend(page);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 38.4192, longitude: 27.1287, accuracy: 15 });
  await openWizard(page);

  await pressNext(page);
  await expectFocusInView(page.getByRole('alert').filter({ hasText: 'Yüklemek için bir fotoğraf seçin' }));
  await choosePhoto(page);
  await pressNext(page);

  await expect(heading(page)).toBeFocused();
  await expect(heading(page)).toHaveAccessibleName('Konum');
  await expect(heading(page)).toHaveAccessibleDescription('Adım 2 / 4');
  // The step has asked for the position by itself, and set no pin with it.
  await expect(page.getByText('Henüz ayarlanmadı')).toBeVisible();
  await pressNext(page);
  await expectFocusInView(page.getByRole('alert').filter({ hasText: 'Konumu seçin' }));

  const locate = page.getByRole('button', { name: 'Konumumu kullan' });
  await locate.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Pin bulunduğunuz yere kondu.' })).toBeVisible();
  await expect(page.getByText('38.419200, 27.128700')).toBeVisible();
  await expect(locate).toBeFocused();
  await expect(page.getByLabel('Adres (isteğe bağlı)')).toHaveAccessibleDescription('0 / 512 karakter');
  await expectNoSidewaysScroll(page);
  await pressNext(page);

  await expect(heading(page)).toHaveAccessibleDescription('Adım 3 / 4');
  await expect(heading(page)).toBeFocused();
  await pressNext(page);
  const vehicles = page.getByRole('group', { name: 'Uygun araç türleri' });
  const sedan = vehicles.getByRole('checkbox', { name: 'Sedan' });
  await expect(sedan).toBeFocused();
  // The box itself is drawn by its card: that is what must be in view.
  await expect(vehicles.getByText('Sedan')).toBeInViewport();
  await expect(sedan).toHaveAccessibleDescription('En az bir araç türü seçin');
  await expect(sedan).toHaveAttribute('aria-invalid', 'true');
  await expectNoSidewaysScroll(page);
  await page.keyboard.press('Space');
  await expect(sedan).toBeChecked();
  await expect(page.getByText('En az bir araç türü seçin')).toHaveCount(0);

  await pressNext(page);
  const parkingContext = page.getByRole('combobox', { name: 'Park yerinin türü' });
  await expectFocusInView(parkingContext);
  await expect(parkingContext).toHaveAccessibleDescription('Park yerinin türünü seçin');
  await parkingContext.selectOption('STREET_PARKING');
  await pressNext(page);
  const legal = page.getByRole('radiogroup', { name: 'Yasal durum' });
  await expect(legal.getByRole('radio').first()).toBeFocused();
  await expect(legal).toHaveAccessibleDescription('Yasadışı veya riskli olarak işaretlenen yerler paylaşılamaz. Yasal durumu seçin');
  await page.keyboard.press('Space');
  await pressNext(page);

  await expect(heading(page)).toHaveAccessibleDescription('Adım 4 / 4');
  await page.getByRole('button', { name: 'Paylaş', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Park yeri paylaşıldı' })).toBeVisible();
  expect(backend.created).toHaveLength(1);
  expect(backend.created[0]).toMatchObject({
    latitude: 38.4192,
    longitude: 27.1287,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
  });
});

// The arrow keys move the map, but only a pointer set the pin on it (AY-25).
test('a keyboard user sets the pin in the middle of the map', async ({ page }) => {
  await installBackend(page);
  await openWizard(page);
  await choosePhoto(page);
  await pressNext(page);
  const pinHere = page.getByRole('button', { name: 'Pini haritanın ortasına koy' });
  const told = page.getByRole('status').filter({ hasText: 'Seçilen koordinatlar:' });
  await expect(told).toContainText('Henüz ayarlanmadı');

  await pinHere.focus();
  await page.keyboard.press('Enter');
  await expect(told).toContainText(/\d\d\.\d{6}, \d\d\.\d{6}/);
  await expect(pinHere).toBeFocused();
  const start = (await told.textContent())!;

  // The button lies on the map. A press of it is not a press of the map too, which would set the pin under it.
  await pinHere.click();
  await expect(told).toHaveText(start);

  const pin = page.locator('.maplibregl-marker');
  const middle = (await pin.boundingBox())!.x;
  const fromMiddle = async () => Math.round((await pin.boundingBox())!.x - middle);
  await page.locator('.maplibregl-canvas').press('ArrowRight');
  // The map glides for a moment after the key, and the pin goes with it.
  await expect.poll(fromMiddle).toBeLessThan(-50);
  await pinHere.press('Enter');
  await expect(told).not.toHaveText(start);
  await expect.poll(async () => Math.abs(await fromMiddle())).toBeLessThanOrEqual(1);

  const [button, map] = [(await pinHere.boundingBox())!, (await page.locator('.maplibregl-map').boundingBox())!];
  expect(button.x).toBeGreaterThanOrEqual(map.x);
  expect(button.x + button.width).toBeLessThanOrEqual(map.x + map.width);
  await expectNoSidewaysScroll(page);
});

test('a wrong coordinate opens its panel and takes the focus; a refused permission is told', async ({ page }) => {
  await installBackend(page);
  await openWizard(page);
  await choosePhoto(page);
  await pressNext(page);

  // Playwright's browser refuses the position unless a test grants it. The step's own question stays
  // quiet; the button says why nothing happened.
  const refusal = page.getByRole('status').filter({ hasText: 'Konum izni verilmedi.' });
  await expect(page.getByRole('button', { name: 'Konumumu kullan' })).toBeVisible();
  await expect(refusal).toHaveCount(0);
  await page.getByRole('button', { name: 'Konumumu kullan' }).click();
  await expect(refusal).toBeVisible();

  await page.getByText('Gelişmiş koordinatlar').click();
  await page.getByLabel('Enlem').fill('38.4192');
  await expect(refusal).toHaveCount(0);
  await page.getByLabel('Boylam').fill('271287');
  await page.getByText('Gelişmiş koordinatlar').click();
  await expect(page.getByLabel('Boylam')).toBeHidden();

  await pressNext(page);
  const longitude = page.getByRole('textbox', { name: /^Boylam/ });
  await expectFocusInView(longitude);
  await expect(longitude).toHaveAccessibleDescription('Boylam -180 ile 180 arasında olmalı');
  await expectNoSidewaysScroll(page);
});

for (const locale of ['tr', 'en']) {
  test(`step 1 and 2 fit a phone in ${locale}: the photo's buttons in one row, the whole search hint`, async ({ page }) => {
    await installBackend(page);
    await page.addInitScript((chosen) => localStorage.setItem('parkio.locale', chosen), locale);
    await openWizard(page);
    await page.locator('input[type="file"]').setInputFiles(testPhotoFile('spot'));
    const chip = page.getByText(/Yüklemeye hazır|Ready to upload/);
    await expect(chip).toBeVisible();
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const parts = await Promise.all(
        [chip, page.getByRole('button', { name: /(Değiştir|Replace)$/ }), page.getByRole('button', { name: /(Kaldır|Remove)$/ })].map(
          (part) => part.elementHandle(),
        ),
      );
      // Read in one go: the card still slides in, so places read one after the other differ.
      const [above, replace, remove] = await page.evaluate(
        (elements) => elements.map((element) => element!.getBoundingClientRect()).map(({ top, bottom }) => ({ top, bottom })),
        parts,
      );
      expect(remove.top, `${width} px`).toBe(replace.top);
      expect(above.bottom, `${width} px`).toBeLessThanOrEqual(replace.top);
    }

    await page.getByRole('button', { name: /^(Devam et|Continue)$/ }).click();
    const search = page.getByRole('combobox', { name: /^(Konum ara|Search location)$/ });
    await expect(search).toBeVisible();
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const { hint, field, inter } = await search.evaluate(async (input: HTMLInputElement) => {
        const style = getComputedStyle(input);
        const size = `${style.fontWeight} ${style.fontSize}`;
        const faces = await document.fonts.load(`${size} "Inter Variable"`, input.placeholder);
        const pen = document.createElement('canvas').getContext('2d')!;
        pen.font = `${size} ${style.fontFamily}`;
        // From the whole box: newer Chromium leaves the padding of an input out of its clientWidth,
        // older Chromium does not.
        const sides = [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth];
        // Chromium keeps the place of a search field's clear button free also while it is not drawn.
        const clearButton = input.type === 'search' ? 14 : 0;
        return {
          hint: pen.measureText(input.placeholder).width,
          field: sides.reduce((rest, side) => rest - parseFloat(side), parseFloat(style.width)) - clearButton,
          inter: faces.length > 0,
        };
      });
      expect(field - hint, `${width} px: a hint of ${hint} px in ${field} px, Inter loaded: ${inter}`).toBeGreaterThanOrEqual(0);
    }
  });
}

test('"All vehicles" and the sizes exclude each other, and a long description shows by how much', async ({ page }) => {
  await installBackend(page);
  await openWizard(page);
  await choosePhoto(page);
  await pressNext(page);
  await page.getByText('Gelişmiş koordinatlar').click();
  await page.getByLabel('Enlem').fill('38.4192');
  await page.getByLabel('Boylam').fill('27.1287');
  await pressNext(page);

  const vehicles = page.getByRole('group', { name: 'Uygun araç türleri' });
  await vehicles.getByText('Sedan').click();
  await vehicles.getByText('Tüm araçlar', { exact: true }).click();
  await expect(vehicles.getByRole('checkbox', { name: 'Sedan' })).not.toBeChecked();
  await vehicles.getByText('SUV').click();
  await expect(vehicles.getByRole('checkbox', { name: /^Tüm araçlar/ })).not.toBeChecked();
  await expect(vehicles.getByRole('checkbox', { name: 'SUV' })).toBeChecked();

  const description = page.getByLabel('Açıklama (isteğe bağlı)');
  await description.fill('a'.repeat(1004));
  await expect(page.getByText('1004 / 1000 karakter')).toBeVisible();
  await pressNext(page);
  await expectFocusInView(description);
  await expect(description).toHaveAccessibleDescription('Açıklama en fazla 1000 karakter olabilir 1004 / 1000 karakter');
  await expectNoSidewaysScroll(page);
});

test('a photo under 480 px on its shorter side is refused before any upload', async ({ page }) => {
  const backend = await installBackend(page);
  await openWizard(page);

  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'small.png', mimeType: 'image/png', buffer: createTestPng(640, 479) });

  const refusal = page.getByRole('alert').filter({ hasText: 'Kısa kenarı en az 480 piksel olan bir fotoğraf seçin.' });
  await expect(refusal).toBeVisible();
  await pressNext(page);
  await expectFocusInView(refusal);
  expect(backend.uploads).toBe(0);
  await choosePhoto(page);
  await expect(refusal).toHaveCount(0);
});

test.describe('a session that ends while sharing', () => {
  const NOTICE = 'Oturumunuz kapanmadan önce girdiğiniz bilgiler duruyor. Yalnızca fotoğrafı yeniden seçmeniz gerekiyor.';
  const storedDraft = (page: Page) => page.evaluate(() => sessionStorage.getItem('parkio.shareDraft'));

  /** Fills the form in; the server has ended the session by the time the share is sent. */
  async function shareIntoEndedSession(page: Page, backend: Backend) {
    await openWizard(page);
    await choosePhoto(page);
    await pressNext(page);
    await page.getByLabel('Adres (isteğe bağlı)').fill('4 numaralı kapı');
    await page.getByText('Gelişmiş koordinatlar').click();
    await page.getByLabel('Enlem').fill('38.4192');
    await page.getByLabel('Boylam').fill('27.1287');
    await pressNext(page);
    await page.getByLabel('Açıklama (isteğe bağlı)').fill('Durağın yanında');
    await page.getByText('Sedan').click();
    await page.getByLabel('Park yerinin türü').selectOption('STREET_PARKING');
    await page.getByRole('radio').first().press('Space');
    await pressNext(page);
    backend.signedIn = null;
    await page.getByRole('button', { name: 'Paylaş', exact: true }).click();

    await expect(page).toHaveURL(/\/login\?/);
    await expect(page.getByText(/Oturumunuz sona erdi/)).toBeVisible();
    await expect(page.getByText(/ayrıntıları kontrol edip/)).toHaveCount(0);
  }

  async function signIn(page: Page, email: string) {
    await page.locator('input[autocomplete="email"]').fill(email);
    await page.locator('input[autocomplete="current-password"]').fill(E2E_PASSWORD);
    await page.getByRole('button', { name: 'Giriş yap', exact: true }).click();
    await expect(page).toHaveURL(/\/upload$/);
    await expect(page.getByRole('progressbar')).toBeVisible();
  }

  test('the same account finds its details again, without the photo', async ({ page }) => {
    const backend = await installBackend(page);
    await shareIntoEndedSession(page, backend);
    const stored = await storedDraft(page);
    expect(stored).toContain('Durağın yanında');
    expect(stored).not.toMatch(/spot\.png|data:|blob:/);

    await signIn(page, FIRST.email);

    await expect(page.getByRole('status').filter({ hasText: NOTICE })).toBeVisible();
    await expectNoSidewaysScroll(page);
    expect(await storedDraft(page)).toBeNull();
    await choosePhoto(page);
    await expect(page.getByText(NOTICE)).toHaveCount(0);
    await pressNext(page);
    await expect(page.getByLabel('Adres (isteğe bağlı)')).toHaveValue('4 numaralı kapı');
    await pressNext(page);
    await expect(page.getByLabel('Açıklama (isteğe bağlı)')).toHaveValue('Durağın yanında');
    await pressNext(page);
    await page.getByRole('button', { name: 'Paylaş', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Park yeri paylaşıldı' })).toBeVisible();
    expect(backend.created).toHaveLength(1);
    expect(backend.created[0]).toMatchObject({ addressText: '4 numaralı kapı', description: 'Durağın yanında' });
  });

  test('a sign-out in another tab keeps nothing', async ({ page, context }) => {
    const backend = await installBackend(page);
    await openWizard(page);
    await choosePhoto(page);
    await pressNext(page);
    await page.getByLabel('Adres (isteğe bağlı)').fill('4 numaralı kapı');
    const otherTab = await context.newPage();
    await installBackend(otherTab, backend);

    await otherTab.goto('/profile');
    await otherTab.getByRole('button', { name: 'Çıkış yap' }).first().click();

    await expect(page).toHaveURL(/\/login\?/);
    await expect(page.getByText(/Oturumunuz sona erdi/)).toBeVisible();
    expect(await storedDraft(page)).toBeNull();
    // The server has confirmed it by now, which must not bring the details back.
    await expect.poll(() => page.evaluate(() => localStorage.getItem('parkio.signOutPending'))).toBeNull();
    expect(await storedDraft(page)).toBeNull();
  });

  test('"Sign out of all devices" in another tab keeps nothing', async ({ page, context }) => {
    const backend = await installBackend(page);
    await openWizard(page);
    await choosePhoto(page);
    await pressNext(page);
    await page.getByLabel('Adres (isteğe bağlı)').fill('4 numaralı kapı');
    const otherTab = await context.newPage();
    await installBackend(otherTab, backend);
    otherTab.on('dialog', (dialog) => dialog.accept());

    await otherTab.goto('/profile');
    await otherTab.getByRole('button', { name: 'Tüm cihazlardan çıkış yap' }).click();

    await expect(page).toHaveURL(/\/login\?/);
    await expect(page.getByText(/Oturumunuz sona erdi/)).toBeVisible();
    await expect.poll(() => storedDraft(page)).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem('parkio.signedOutEverywhere'))).toBeNull();
  });

  test('a password change in another tab keeps them for the way back', async ({ page, context }) => {
    const backend = await installBackend(page);
    await openWizard(page);
    await choosePhoto(page);
    await pressNext(page);
    await page.getByLabel('Adres (isteğe bağlı)').fill('4 numaralı kapı');
    const otherTab = await context.newPage();
    await installBackend(otherTab, backend);

    await otherTab.goto('/profile');
    await otherTab.getByLabel('Mevcut şifre').fill(E2E_PASSWORD);
    await otherTab.getByLabel('Yeni şifre', { exact: true }).fill(E2E_NEW_PASSWORD);
    await otherTab.getByLabel('Yeni şifreyi onayla').fill(E2E_NEW_PASSWORD);
    await otherTab.getByRole('button', { name: 'Şifreyi değiştir' }).click();

    await expect(page).toHaveURL(/\/login\?/);
    await expect(page.getByText(/Oturumunuz sona erdi/)).toBeVisible();
    await signIn(page, FIRST.email);
    await expect(page.getByRole('status').filter({ hasText: NOTICE })).toBeVisible();
  });

  test('another account that signs out of all devices leaves them to their owner', async ({ page, context }) => {
    const backend = await installBackend(page);
    await openWizard(page);
    await choosePhoto(page);
    await pressNext(page);
    await page.getByLabel('Adres (isteğe bağlı)').fill('4 numaralı kapı');
    backend.signedIn = SECOND;
    const otherTab = await context.newPage();
    await installBackend(otherTab, backend);
    otherTab.on('dialog', (dialog) => dialog.accept());

    await otherTab.goto('/profile');
    await otherTab.getByRole('button', { name: 'Tüm cihazlardan çıkış yap' }).click();

    await expect(page).toHaveURL(/\/login\?/);
    expect(await storedDraft(page)).toContain('4 numaralı kapı');
    await signIn(page, FIRST.email);
    await expect(page.getByRole('status').filter({ hasText: NOTICE })).toBeVisible();
  });

  test('another account that signs in on the same browser never sees them', async ({ page }) => {
    const backend = await installBackend(page);
    await shareIntoEndedSession(page, backend);
    expect(await storedDraft(page)).not.toBeNull();

    await signIn(page, SECOND.email);

    expect(await storedDraft(page)).toBeNull();
    await expect(page.getByText(NOTICE)).toHaveCount(0);
    await choosePhoto(page);
    await pressNext(page);
    await expect(page.getByLabel('Adres (isteğe bağlı)')).toHaveValue('');
    await expect(page.getByText('Henüz ayarlanmadı')).toBeVisible();
  });
});
