import { expect, test, type Locator, type Page } from '@playwright/test';
import { mockSignedInSession } from './fixtures/session';

/**
 * /map keeps its search row, its results and its map apart on every size: on a phone the results are a
 * sheet below the map, on a phone held sideways (or a page zoomed to 200 % on a laptop) a sheet beside
 * it, on a tablet held upright a narrower sheet, and from 1024 px on a sidebar. The place searched and
 * the map's controls stay in the part of the map that is free, for the keyboard too.
 *
 * The sizes are set here, so every viewport project runs all of them.
 */

const CENTER = { lat: 41.01, lng: 28.97 };
const spots = Array.from({ length: 6 }, (_, index) => {
  const serial = String(index + 1).padStart(12, '0');
  return {
    id: `0b8f6c3a-0000-4000-8000-${serial}`,
    mediaId: `0b8f6c3a-0000-4000-9000-${serial}`,
    // The first lies at the place searched, the last well below the view.
    latitude: CENTER.lat - index * 0.0012,
    longitude: CENTER.lng,
    addressText: `${index + 1} Harbour Road`,
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    expiresAt: '2999-01-01T00:00:00Z',
    createdAt: '2026-06-13T10:00:00Z',
    updatedAt: '2026-06-13T10:00:00Z',
  };
});

/** A record that has run for two hours, so its card asks whether the car is still there. */
const runningRecord = () => ({
  id: '0b8f6c3a-0000-4000-a000-000000000001',
  status: 'ACTIVE',
  parkingSource: 'MANUAL',
  startedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
  endedAt: null,
  // North of the spots, clear of their markers.
  latitude: CENTER.lat + 0.002,
  longitude: CENTER.lng,
  estimatedFee: null,
  lastConfirmedAt: null,
  completionType: null,
});

const ONE_PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function openMap(
  page: Page,
  size: { width: number; height: number },
  { parked = false, place = '', tiles = false }: { parked?: boolean; place?: string; tiles?: boolean } = {},
) {
  await page.setViewportSize(size);
  await page.addInitScript(() => {
    localStorage.setItem('parkio.locale', 'en');
    const shifts: number[] = [];
    (window as Window & { __shifts?: number[] }).__shifts = shifts;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) shifts.push((entry as PerformanceEntry & { value: number }).value);
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.route(/openstreetmap\.org|api\.maptiler\.com|fonts\.(googleapis|gstatic)\.com/, (route) =>
    // Without its tiles the page says so, in a notice below the search row.
    tiles && /\.png$/.test(new URL(route.request().url()).pathname)
      ? route.fulfill({ contentType: 'image/png', body: ONE_PIXEL })
      : route.abort(),
  );
  const json = (data: unknown) => ({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(data),
  });
  await page.route('**/api/v1/parking/spots/nearby**', (route) => route.fulfill(json(spots)));
  await page.route('**/api/v1/parking/sessions/active', (route) =>
    route.fulfill(parked ? json(runningRecord()) : { status: 204 }),
  );
  await page.route('**/api/v1/notifications/me*', (route) => route.fulfill(json([])));
  await page.route('**/api/v1/notifications/me/unread-count', (route) => route.fulfill(json({ count: 0 })));
  await mockSignedInSession(page);
  await page.goto(`/map?lat=${CENTER.lat}&lng=${CENTER.lng}${place && `&place=${place}`}`);
  await expect(page.getByRole('link', { name: '1 Harbour Road', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(marker(page, 1)).toBeVisible();
}

const marker = (page: Page, number: number) =>
  page.getByRole('button', { name: new RegExp(`^Community parking spot near ${number} Harbour Road,`) });

/** What lies over the middle of the element instead of it: '' for nothing. */
async function coveredBy(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    if (!hit) return 'outside the view';
    return element.contains(hit) ? '' : (hit.closest('[aria-label], [data-testid]') ?? hit).outerHTML.slice(0, 120);
  });
}

/** Waits until the element has stopped moving. */
async function restOf(page: Page, selector: string) {
  await page.locator(selector).evaluate(async (element) => {
    let last = NaN;
    for (let same = 0; same < 15; ) {
      await new Promise(requestAnimationFrame);
      const { top } = element.getBoundingClientRect();
      same = top === last ? same + 1 : 0;
      last = top;
    }
  });
}

const FIRST_MARKER = '[aria-label^="Community parking spot near 1 Harbour Road,"]';
const SIZES = [
  { name: 'a phone', width: 360, height: 740, sheet: true },
  { name: 'a phone held sideways', width: 740, height: 360, sheet: true },
  { name: 'a laptop at 200 % zoom', width: 720, height: 450, sheet: true },
  { name: 'a tablet held upright', width: 768, height: 1024, sheet: true },
  { name: 'a small laptop', width: 1024, height: 768, sheet: false },
];

test.describe('/map panels', () => {
  for (const { name, width, height, sheet } of SIZES) {
    test(`leave the place searched, the map controls and the first result free on ${name}`, async ({ page }) => {
      await openMap(page, { width, height });
      await expect(page.getByRole('button', { name: /Search results, half/ })).toHaveCount(sheet ? 1 : 0);

      await expect.poll(() => coveredBy(page, FIRST_MARKER), { message: 'the place searched' }).toBe('');
      for (const control of ['Zoom in', 'Zoom out', 'Use my location']) {
        const button = page.getByTestId('map-floating-controls').getByRole('button', { name: control });
        await button.click({ trial: true, timeout: 5_000 });
      }

      // The first result shows without scrolling, clear of the navigation bar.
      const first = page.getByRole('link', { name: '1 Harbour Road', exact: true });
      await expect(first).toBeInViewport({ ratio: 1 });
      await first.click({ trial: true, timeout: 5_000 });

      // The search row or panel and the results lie side by side or one above the other.
      const search = await page.getByRole('combobox', { name: 'Search location' }).boundingBox();
      const results = await page.getByRole('region', { name: 'Search results', exact: true }).boundingBox();
      if (!search || !results) throw new Error('no search field or no results');
      const apart = search.y + search.height <= results.y || search.x + search.width <= results.x;
      expect(apart, 'the search field and the results are apart').toBe(true);
    });
  }

  for (const { width, height } of [SIZES[0], SIZES[3]]) {
    test(`keep the answers of the place search above the line below the field at ${width}x${height}`, async ({ page }) => {
      await openMap(page, { width, height }, { place: 'Harbour' });
      await page.route('**/api/v1/geocoding/search**', (route) =>
        route.fulfill({
          json: {
            degraded: false,
            results: [1, 2].map((number) => ({
              id: `place-${number}`,
              displayName: `Pier ${number}, Istanbul`,
              lat: CENTER.lat,
              lng: CENTER.lng,
              primary: `Pier ${number}`,
              secondary: 'Istanbul',
            })),
          },
        }),
      );
      await expect(page.getByText('Near Harbour')).toBeVisible();
      await page.getByRole('combobox', { name: 'Search location' }).fill('Pier');

      // In its upper part, where the line below the field lay over it.
      await page.getByRole('option', { name: /Pier 1/ }).click({ trial: true, timeout: 5_000, position: { x: 60, y: 14 } });
    });
  }

  for (const { width, height } of [
    { width: 1366, height: 657 },
    { width: 1280, height: 593 },
  ]) {
    test(`keep every button of the cards clear of the search panel at ${width}x${height}`, async ({ page }) => {
      await openMap(page, { width, height }, { parked: true });
      await expect(page.getByTestId('active-parking-session-card')).toBeVisible();
      await marker(page, 1).click();
      await expect(page.getByRole('group', { name: /1 Harbour Road/ })).toBeVisible();
      const cards = page
        .getByTestId('active-parking-session-card')
        .or(page.getByRole('group', { name: /1 Harbour Road/ }));

      // The answers of its question, the way to the car, and the spot's own.
      const buttons = await cards.getByRole('button').or(cards.getByRole('link')).all();
      expect(buttons.length).toBeGreaterThan(5);
      for (const button of buttons) await button.click({ trial: true, timeout: 5_000 });
    });
  }

  for (const { width, height } of [
    { width: 1024, height: 768 },
    { width: 1366, height: 657 },
    { width: 1920, height: 953 },
  ]) {
    test(`keep the retry of missing map tiles within reach at ${width}x${height}`, async ({ page }) => {
      await openMap(page, { width, height });
      const notice = page.getByTestId('map-tile-degraded-notice');
      await expect(notice).toBeVisible({ timeout: 15_000 });

      await notice.getByRole('button').click({ trial: true, timeout: 5_000 });
    });
  }

  test('have one locate button over an open map, whatever room the rail has', async ({ page }) => {
    await openMap(page, SIZES[0]);
    const handle = page.getByRole('button', { name: /\. Search results, / });
    const locate = page.getByRole('button', { name: 'Use my location' });
    const rail = page.getByTestId('map-floating-controls');
    const one = async (state: string, onRail: number) => {
      await expect(rail, state).toHaveCount(onRail);
      await expect(locate, state).toHaveCount(1);
      await locate.click({ trial: true, timeout: 5_000 });
    };
    await one('half open', 1);
    await handle.press('End');
    await one('collapsed', 1);
    // What the browser's bars leave of a small phone: no room for the rail.
    await page.setViewportSize({ width: 320, height: 480 });
    await one('a low phone, collapsed', 0);
    // A place's card takes the room; closing it brings the button back.
    await marker(page, 1).press('Enter');
    const card = page.getByRole('group', { name: /^Selected spot: / });
    await expect(card).toBeVisible();
    await expect(locate).toHaveCount(0);
    await card.getByRole('button', { name: /close/i }).press('Enter');
    await one('a low phone, card closed', 0);
    // Under the whole sheet there is no map to move.
    await handle.press('Home');
    await expect(rail).toHaveCount(0);
    await expect(locate).toHaveCount(0);
  });

  test('leave the shadow of the cards room beside their round corners', async ({ page }) => {
    await openMap(page, SIZES[0]);
    await page.getByRole('button', { name: /Search results, half/ }).press('ArrowDown');
    const card = page.getByTestId('park-here-start');
    for (const { width, height } of [SIZES[0], SIZES[3], SIZES[4]]) {
      await page.setViewportSize({ width, height });
      await expect(card).toBeVisible();
      // From the card to what cuts it off: the nearest ancestor that scrolls.
      const room = () =>
        card.evaluate((element) => {
          let scroller = element.parentElement!;
          while (getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement!;
          const [inner, outer] = [element.getBoundingClientRect(), scroller.getBoundingClientRect()];
          return Math.min(
            inner.top - outer.top,
            inner.left - outer.left,
            outer.right - inner.right,
            outer.bottom - inner.bottom,
          );
        });
      // Polled: the card slides in.
      await expect.poll(room, `${width}x${height}`).toBeGreaterThanOrEqual(8);
      if (width >= 1024) continue;
      // The room moves nothing: the sheet, the card and the map's controls stay 8 px apart.
      const gaps = async () => {
        const boxes = [page.getByTestId('map-floating-controls'), card, page.getByRole('region', { name: 'Search results', exact: true })];
        const [rail, cards, sheet] = await Promise.all(boxes.map((part) => part.boundingBox()));
        if (!rail || !cards || !sheet) return 'no boxes';
        return [cards.y - (rail.y + rail.height), sheet.y - (cards.y + cards.height)].map(Math.round);
      };
      await expect.poll(gaps, `${width}x${height}`).toEqual([8, 8]);
    }
  });

  for (const { width, height } of [SIZES[0], SIZES[1]]) {
    test(`do not move the page while it loads at ${width}x${height}`, async ({ page }) => {
      await openMap(page, { width, height });
      // The tile notice takes room at the top last of all.
      await expect(page.getByTestId('map-tile-degraded-notice')).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(400);

      const shifts = await page.evaluate(() => (window as Window & { __shifts?: number[] }).__shifts ?? []);
      expect(shifts.reduce((sum, value) => sum + value, 0)).toBeLessThan(0.02);
    });
  }

  for (const { width, height } of [SIZES[1], { width: 320, height: 480 }]) {
    test(`keep every search option within reach at ${width}x${height}`, async ({ page }) => {
      await openMap(page, { width, height });
      await page.getByRole('button', { name: 'Search options' }).click();

      const submit = page.getByRole('button', { name: 'Search nearby' });
      // To the middle, as far as the panel goes: "if needed" stops at the panel's edge in whole pixels,
      // which can leave a part of a pixel of a button that already showed outside.
      await submit.evaluate((button) => button.scrollIntoView({ block: 'center' }));
      await expect(submit).toBeInViewport({ ratio: 1 });
      await submit.click({ trial: true, timeout: 5_000 });
    });
  }

  for (const { width, height, open } of [
    { width: 360, height: 740, open: 'card' },
    { width: 740, height: 360, open: 'card' },
    { width: 1024, height: 768, open: 'card' },
    { width: 720, height: 450, open: 'search options' },
  ]) {
    test(`show every marker the keyboard reaches at ${width}x${height}, with the ${open} open`, async ({ page }) => {
      await openMap(page, { width, height });
      if (open === 'card') {
        await marker(page, 1).focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('group', { name: /1 Harbour Road/ })).toBeFocused();
      } else {
        await page.getByRole('button', { name: 'Search options' }).focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('button', { name: 'Search nearby' })).toBeVisible();
      }
      for (const { addressText } of spots) {
        const selector = `[aria-label^="Community parking spot near ${addressText},"]`;
        await page.locator(selector).focus();
        // Once the map rests: on the way the marker may show for a moment.
        await restOf(page, selector);
        expect(await coveredBy(page, selector), addressText).toBe('');
      }
    });
  }

  for (const [key, from, to] of [
    ['ArrowDown', 'half', 'collapsed'],
    ['ArrowUp', 'collapsed', 'half'],
  ]) {
    test(`keep the place searched in the middle when a zoom button cuts into the move to ${to}`, async ({ page }) => {
      await openMap(page, { width: 360, height: 740 });
      // The tile notice moves the middle, and the map follows it only with its next move.
      await expect(page.getByTestId('map-tile-degraded-notice')).toBeVisible({ timeout: 15_000 });
      const handle = page.getByRole('button', { name: new RegExp(`Search results, ${from}`) });
      if (from === 'collapsed') await page.getByRole('button', { name: /Search results, half/ }).press('ArrowDown');
      await expect(handle).toBeVisible();
      await restOf(page, FIRST_MARKER);

      // Both in the page, so that the second comes while the map still moves.
      await handle.evaluate(async (element, pressed) => {
        element.dispatchEvent(new KeyboardEvent('keydown', { key: pressed, bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 100));
        document.querySelector<HTMLElement>('[aria-label="Zoom in"]')!.click();
      }, key);
      await expect(page.getByRole('button', { name: new RegExp(`Search results, ${to}`) })).toBeVisible();

      const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;
      const offMiddle = async () => {
        const place = await box(FIRST_MARKER);
        const top = await box('[data-testid="map-phone-top-overlay"]');
        const below = await box(to === 'half' ? '[data-map-results]' : '[data-testid="park-here-start"]');
        return Math.abs(place.y + place.height / 2 - (top.y + top.height + below.y) / 2);
      };
      // Polled: the place does not move while the map only zooms, so its being still says nothing.
      await expect.poll(offMiddle).toBeLessThan(16);
    });
  }

  test('follow a drag that begins while the map makes room for the sheet', async ({ page }) => {
    await openMap(page, { width: 360, height: 740 });
    await expect(page.getByTestId('map-tile-degraded-notice')).toBeVisible({ timeout: 15_000 });
    await restOf(page, FIRST_MARKER);
    const placeY = async () => (await page.locator(FIRST_MARKER).boundingBox())!.y;
    // Beside the marker, in the part of the map that is free with the sheet up and down.
    const from = (await placeY()) + 20;
    await page.mouse.move(60, from);

    // Sent in the page: a key press through Playwright waits, and the map would have come to rest.
    await page.getByRole('button', { name: /Search results, half/ }).evaluate((element) => {
      element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    await page.mouse.down();
    // The press has stopped the map. A few frames in which nothing may start it again.
    await page.waitForTimeout(100);
    const pressed = await placeY();
    await page.mouse.move(60, from - 60, { steps: 6 });
    await expect.poll(placeY).toBeLessThan(pressed - 50);
    await page.mouse.up();
  });

  test('bring the chosen place out from under a sheet that covers it below a resting finger', async ({ page }) => {
    await openMap(page, { width: 360, height: 740 });
    await marker(page, 1).click();
    await expect(page.getByRole('group', { name: /1 Harbour Road/ })).toBeVisible();
    await restOf(page, FIRST_MARKER);
    const placeY = async () => (await page.locator(FIRST_MARKER).boundingBox())!.y;
    const start = await placeY();
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 60, y }] });

    // A flick beside the marker, and a second touch that stops the map while it still glides.
    await touch('touchStart', start);
    for (const by of [30, 60, 90, 120, 150]) await touch('touchMove', start + by);
    await touch('touchEnd');
    await touch('touchStart', start + 60);
    const stopped = await placeY();
    expect(stopped).toBeGreaterThan(start + 100);

    await page.getByRole('button', { name: /Search results, collapsed/ }).evaluate((element) => {
      element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    await expect(page.getByRole('button', { name: /Search results, half/ })).toBeVisible();
    await expect.poll(() => coveredBy(page, FIRST_MARKER)).not.toBe('');
    // Nothing moves the map under the finger: that would cut off a drag which the finger may begin.
    await page.waitForTimeout(400);
    expect(Math.abs((await placeY()) - stopped)).toBeLessThan(2);

    // A phone gives no click after a touch this long; the browser of the test does.
    await page.evaluate(() =>
      window.addEventListener('click', (event) => event.stopImmediatePropagation(), { capture: true, once: true }),
    );
    await touch('touchEnd');
    await expect.poll(() => coveredBy(page, FIRST_MARKER)).toBe('');
  });

  test('take the keyboard through search and results to a marker, its card and back', async ({ page }) => {
    await openMap(page, { width: 360, height: 740 });
    await page.getByRole('combobox', { name: 'Search location' }).focus();

    // Everything Tab reaches before the first marker.
    const reached: string[] = [];
    for (let press = 0; press < 60; press += 1) {
      await page.keyboard.press('Tab');
      const name = await page.evaluate(() => {
        const element = document.activeElement;
        return element?.getAttribute('aria-label') ?? element?.textContent?.trim() ?? '';
      });
      if (name.startsWith('Community parking spot near')) break;
      reached.push(name);
    }
    expect(reached).toContain('6 Harbour Road');
    expect(await page.evaluate(() => document.activeElement?.closest('.maplibregl-marker') !== null)).toBe(true);

    // This one starts below the view: the map brings it out from under the sheet.
    await marker(page, 6).focus();
    await expect
      .poll(() => coveredBy(page, '[aria-label^="Community parking spot near 6 Harbour Road,"]'))
      .toBe('');

    await page.keyboard.press('Enter');
    const card = page.getByRole('group', { name: /6 Harbour Road/ });
    await expect(card).toBeFocused();
    await expect.poll(() => coveredBy(page, '[aria-label^="Community parking spot near 6 Harbour Road,"]')).toBe('');
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(marker(page, 6)).toBeFocused();
  });

  test('leave the parked car room for its buttons on a phone held sideways with text at 200 %', async ({ page }) => {
    // Chromium's setting "Font size", which moves the root font size and the rem of the media queries.
    const session = await page.context().newCDPSession(page);
    await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 32 } });
    await openMap(page, { width: 640, height: 360 }, { parked: true, tiles: true });
    const handle = page.getByRole('button', { name: /Search results, half/ });
    await handle.press('ArrowDown');
    await expect(page.getByRole('button', { name: /Search results, collapsed/ })).toBeVisible();
    await restOf(page, 'section[aria-label="Search results"][data-state]');

    // Each one scrolls into the room between the search row and the sheet, and shows enough to be found.
    for (const button of ['active-parking-find-my-car', 'active-parking-cancel', 'active-parking-leave']) {
      const target = page.getByTestId(button);
      await target.click({ trial: true, timeout: 5_000 });
      await expect(target).toBeInViewport({ ratio: 0.6 });
    }
    await page.getByTestId('active-parking-leave').click();
    await page.getByTestId('active-parking-confirm-leave').click({ trial: true, timeout: 5_000 });

    // The closed sheet still shows its line and the sources of the map above the tab bar.
    const bar = (await page.getByRole('navigation').locator('visible=true').last().boundingBox())!;
    for (const line of ['map-sheet-summary', 'map-attribution']) {
      const box = (await page.getByTestId(line).boundingBox())!;
      expect(box.height, line).toBeGreaterThan(20);
      expect(box.y + box.height, line).toBeLessThanOrEqual(bar.y + 0.5);
    }
  });

  test('give the cards the room of the closed sheet while they are in use at 320x256', async ({ page }) => {
    // What 1280x1024 shows at 400 %: the search row, the closed sheet and the tab bar leave a strip.
    await openMap(page, { width: 320, height: 256 }, { parked: true, tiles: true });
    await page.getByRole('button', { name: /Search results, half/ }).press('ArrowDown');
    const handle = page.getByRole('button', { name: /Search results, collapsed/ });
    await expect(handle).toBeVisible();
    await restOf(page, 'section[aria-label="Search results"][data-state]');
    const room = page.getByTestId('map-phone-card-stack');
    const heightOfRoom = async () => (await room.boundingBox())!.height;
    /** Every control is whole and uncovered while it has the focus. */
    const expectControlsWhole = async (card: Locator) => {
      const controls = await card.getByRole('button').or(card.getByRole('link')).all();
      expect(controls.length).toBeGreaterThan(2);
      for (const control of controls) {
        await control.focus();
        await expect(control).toBeInViewport({ ratio: 0.95 });
        expect(await coveredBy(page, ':focus')).toBe('');
      }
    };

    await expectControlsWhole(page.getByTestId('active-parking-session-card'));
    await handle.focus();
    expect(await coveredBy(page, ':focus')).toBe('');

    // A press on the strip opens it as well.
    await expect.poll(heightOfRoom).toBeLessThan(40);
    const strip = (await room.boundingBox())!;
    await page.mouse.click(strip.x + strip.width / 2, strip.y + strip.height / 2);
    await expect.poll(heightOfRoom).toBeGreaterThan(80);

    await marker(page, 1).focus();
    await page.keyboard.press('Enter');
    const card = page.getByRole('group', { name: /1 Harbour Road/ });
    await expect(card).toBeFocused();
    await expectControlsWhole(card);
    // The sheet comes to the front with the keyboard.
    await handle.focus();
    expect(await coveredBy(page, ':focus')).toBe('');

    // A chosen place has the room without the focus too, as after a reload.
    await page.reload();
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card).not.toBeFocused();
    await expect.poll(heightOfRoom).toBeGreaterThan(80);
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);

    // A toast takes none of it: it would leave nothing.
    await page.route('**/api/v1/parking/sessions/*/complete', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...runningRecord(), status: 'COMPLETED', endedAt: new Date().toISOString() }),
      }),
    );
    await page.getByTestId('active-parking-leave').click();
    await page.getByTestId('active-parking-confirm-leave').click();
    const toast = page.locator('[data-sonner-toast]');
    await expect(toast).toBeVisible();
    await room.getByRole('button').first().focus();
    await restOf(page, '[data-sonner-toast]');
    expect(await heightOfRoom()).toBeGreaterThan(80);
    await expect(toast).toBeVisible();
  });
});
