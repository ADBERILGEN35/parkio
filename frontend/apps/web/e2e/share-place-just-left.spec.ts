import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { testPhotoFile } from './fixtures/photo';
import { mockSignedInSession } from './fixtures/session';

/**
 * Leaving a parking place: the map offers to share it, and the share form opens with its pin there. With
 * the keyboard, on a small phone and with large text, in both languages.
 */

const PARKED = { latitude: 38.4237, longitude: 27.1428 };

const ONE_PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** The server of a driver whose car has stood there for two hours. */
async function mockApi(page: Page, locale: 'tr' | 'en') {
  let running = true;
  const record = {
    id: '0b8f6c3a-0000-4000-a000-000000000001',
    status: 'ACTIVE',
    parkingSource: 'MANUAL',
    startedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
    endedAt: null,
    ...PARKED,
    estimatedFee: null,
    lastConfirmedAt: null,
    completionType: null,
  };
  await page.addInitScript((value) => {
    localStorage.setItem('parkio.locale', value);
    // Counts how often the page asks where the driver is.
    const asked = window as Window & { __asked?: number };
    asked.__asked = 0;
    navigator.geolocation.getCurrentPosition = (found) => {
      asked.__asked! += 1;
      const coords = { latitude: 38.4242, longitude: 27.1433, accuracy: 20 };
      setTimeout(() => found({ coords, timestamp: Date.now() } as GeolocationPosition));
    };
  }, locale);
  // With its tiles and a position the map shows no notice, which would take room from the cards.
  await page.route((url) => url.hostname !== 'localhost', (route) =>
    new URL(route.request().url()).pathname.endsWith('.png')
      ? route.fulfill({ contentType: 'image/png', body: ONE_PIXEL })
      : route.abort(),
  );
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, '');
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (path === '/parking/sessions/active') return running ? json(record) : route.fulfill({ status: 204 });
    if (path === `/parking/sessions/${record.id}/complete`) {
      running = false;
      return json({ ...record, status: 'COMPLETED', endedAt: new Date().toISOString(), completionType: 'MANUAL' });
    }
    if (path === '/parking/spots/nearby' || path === '/notifications/me') return json([]);
    if (path === '/notifications/me/unread-count') return json({ count: 0 });
    return json({ code: 'NOT_MOCKED', message: path }, 404);
  });
  await mockSignedInSession(page);
}

/** Leaves with the keyboard alone: the question takes the focus first, on the button that changes nothing. */
async function leave(page: Page) {
  await page.getByTestId('active-parking-leave').press('Enter');
  await expect(page.getByTestId('active-parking-keep-session')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('active-parking-confirm-leave')).toBeFocused();
  await page.keyboard.press('Enter');
}

/** Whole on the screen, free to press, large enough for a finger, and with its words unbroken. */
async function expectReachable(control: Locator) {
  await expect(control).toBeVisible();
  const wrong = await control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const middle = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    const broken: string[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const word of (node.textContent ?? '').matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1) broken.push(word[0]);
      }
    }
    return [
      box.left < 0 || box.right > window.innerWidth ? `reaches from ${box.left} to ${box.right}` : '',
      Math.round(box.height) < 44 ? `only ${box.height} px high` : '',
      element.contains(middle) ? '' : `not what is at ${Math.round(box.top)} to ${Math.round(box.bottom)}: ${middle?.outerHTML.slice(0, 120)}`,
      broken.length ? `broken: ${broken.join(', ')}` : '',
    ].filter(Boolean);
  });
  expect(wrong, await control.innerText()).toEqual([]);
}

/** The first line of the title is free to read, also where the card is taller than its room. */
async function expectTitleInView(offer: Locator, title: string) {
  await expect
    .poll(() =>
      offer.getByText(title, { exact: true }).evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const line = range.getClientRects()[0]!;
        return element.contains(document.elementFromPoint(line.left + 2, line.top + line.height / 2));
      }),
    )
    .toBe(true);
}

const words = {
  tr: {
    title: 'Ayrıldığınız park yerini paylaşın',
    share: 'Paylaş',
    close: 'Kapat',
    parked: 'Park oturumu başlat',
    ready: 'Yüklemeye hazır',
    next: 'Devam et',
    pin: 'Seçilen konum: Ayrıldığınız park yeri',
  },
  en: {
    title: 'Share the spot you just left',
    share: 'Share',
    close: 'Close',
    parked: 'Start parking session',
    ready: 'Ready to upload',
    next: 'Continue',
    pin: 'Selected location: The spot you just left',
  },
};

for (const { size, width, height, text } of [
  { size: 'a phone 360 px wide', width: 360, height: 640, text: 16 },
  { size: 'a phone 320 px wide with text at 200 %', width: 320, height: 640, text: 32 },
  { size: 'a phone held sideways', width: 740, height: 360, text: 16 },
  { size: 'a laptop', width: 1280, height: 800, text: 16 },
]) {
  for (const locale of ['tr', 'en'] as const) {
    test(`the place just left can be shared, or not, with the keyboard on ${size} (${locale})`, async ({ page }) => {
      const say = words[locale];
      await page.setViewportSize({ width, height });
      const session = await page.context().newCDPSession(page);
      await session.send('Page.setFontSizes', { fontSizes: { standard: text, fixed: text } });
      await mockApi(page, locale);
      await page.goto('/map');
      await leave(page);
      const offer = page.getByRole('group', { name: say.title });
      await expect(offer).toBeFocused();
      await expectTitleInView(offer, say.title);
      await page.keyboard.press('Tab');
      const share = offer.getByRole('button', { name: say.share });
      await expect(share).toBeFocused();
      await expectReachable(share);
      await page.keyboard.press('Tab');
      const close = offer.getByRole('button', { name: say.close });
      await expect(close).toBeFocused();
      await expectReachable(close);

      // The map has asked where the driver is, once when it opened. The form has no reason to.
      await page.evaluate(() => {
        (window as Window & { __asked?: number }).__asked = 0;
      });
      await share.press('Enter');
      await expect(page).toHaveURL(/\/upload$/);
      await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
      await page.locator('input[type="file"]').setInputFiles(testPhotoFile('spot'));
      await expect(page.getByText(say.ready)).toBeVisible();
      await page.getByRole('button', { name: say.next }).press('Enter');
      await expect(page.getByText(say.pin)).toBeVisible();
      await expect(page.getByText('38.423700, 27.142800')).toBeVisible();
      expect(await page.evaluate(() => (window as Window & { __asked?: number }).__asked)).toBe(0);
      expect(await page.evaluate(() => JSON.stringify([history.state, location.href, { ...sessionStorage }]))).not.toContain('38.4237');
    });

    test(`the offer to share the place just left goes away when closed, on ${size} (${locale})`, async ({ page }) => {
      const say = words[locale];
      await page.setViewportSize({ width, height });
      const session = await page.context().newCDPSession(page);
      await session.send('Page.setFontSizes', { fontSizes: { standard: text, fixed: text } });
      await mockApi(page, locale);
      await page.goto('/map');
      await leave(page);
      const offer = page.getByRole('group', { name: say.title });
      await offer.getByRole('button', { name: say.close }).press('Enter');
      await expect(offer).toHaveCount(0);
      const parked = page.getByRole('region', { name: say.parked });
      await expect(parked).toBeFocused();
      await page.keyboard.press('Tab');
      const start = parked.getByRole('button');
      await expect(start).toBeFocused();
      await expectReachable(start);
    });
  }
}
