import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

/**
 * N-11: sustained map style / tile failures show a visible accessible alert on /map and /explore.
 * Runs on a dedicated Vite server with a synthetic MapTiler key and public explore on
 * (`playwright.map-unavailable.config.ts`), so style.json and tile URLs are real network requests
 * the test can mock. All external hosts are blocked.
 */

const USER_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';
const user = { id: USER_ID, email: 'tester@parkio.dev', status: 'ACTIVE', roles: ['USER'] };

const VIEWPORTS = [
  { width: 1280, height: 720 },
  { width: 375, height: 812 },
] as const;

/** Style with a single raster source so tile 403s fire MapLibre source/tile errors after the style loads. */
const STYLE_WITH_TILES = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: ['https://api.maptiler.com/tiles/n11-synthetic/{z}/{x}/{y}.png'],
      tileSize: 256,
    },
  },
  layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
};

/** Style with no tile sources — successful basemap chrome without network tiles. */
const STYLE_NO_TILES = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#eef1f5' } }],
};

const EXPLORE_FACILITIES = {
  facilities: [
    {
      id: 'fac-n11-1',
      displayName: 'N11 Synthetic Garage',
      addressText: '1 Test Street',
      latitude: 41.015,
      longitude: 28.98,
      sourceLabel: 'Test',
      facilityType: 'GARAGE',
      totalCapacity: 100,
      availableCapacity: 40,
      occupancyStatus: 'AVAILABLE',
      distanceMeters: 120,
    },
  ],
  truncated: false,
};

async function blockExternal(page: Page) {
  await page.route(
    (url) => url.hostname !== 'localhost' && url.hostname !== '127.0.0.1',
    (route) => route.abort(),
  );
}

async function mockApi(page: Page, { signedIn }: { signedIn: boolean }) {
  await page.addInitScript(() => {
    localStorage.setItem('parkio.locale', 'en');
  });
  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '');
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });

    if (method === 'POST' && path === '/auth/refresh-token') {
      return signedIn
        ? json({
            accessToken: 'access-user',
            tokenType: 'Bearer',
            accessTokenExpiresAt: '2999-01-01T00:00:00Z',
            refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
            user,
          })
        : json({ code: 'INVALID_TOKEN', message: 'No session', traceId: 'n11' }, 401);
    }
    if (method === 'GET' && path === '/auth/registration-mode') return json({ mode: 'OPEN' });
    if (method === 'GET' && path === '/auth/me') return json(user);
    if (method === 'GET' && path === '/users/me') {
      return json({
        id: USER_ID,
        authUserId: USER_ID,
        email: user.email,
        displayName: 'Test Driver',
        phoneNumber: null,
        city: 'Izmir',
        status: 'ACTIVE',
        createdAt: '2026-01-01T09:00:00Z',
      });
    }
    if (method === 'GET' && path === '/users/me/stats') {
      return json({ trustScore: 72, trustBand: 'HIGH_TRUST', totalPoints: 10, currentLevel: 1 });
    }
    if (method === 'GET' && path === '/users/me/preferences') {
      return json({ preferredRadiusMeters: 1500, notificationsEnabled: true, preferredLocale: null });
    }
    if (method === 'GET' && path === '/parking/sessions/active') return route.fulfill({ status: 204, body: '' });
    if (method === 'GET' && path === '/parking/sessions/lifecycle-config') {
      return json({ sessionEnabled: true, allowManualStart: true });
    }
    if (method === 'GET' && path.endsWith('/nearby')) return json([]);
    if (method === 'GET' && path === '/notifications/me') return json([]);
    if (method === 'GET' && path === '/notifications/me/unread-count') return json({ count: 0 });
    if (method === 'GET' && path === '/public/explore/facilities') return json(EXPLORE_FACILITIES);
    return json({});
  });
}

async function fulfillStyle(page: Page, body: unknown, status = 200) {
  await page.route(/^https:\/\/api\.maptiler\.com\/maps\/[^/]+\/style\.json/, (route) =>
    route.fulfill({
      status,
      contentType: 'application/json',
      body: status === 200 ? JSON.stringify(body) : 'forbidden',
    }),
  );
}

async function fulfillTiles(page: Page, status: number) {
  await page.route(/^https:\/\/api\.maptiler\.com\/tiles\/n11-synthetic\//, (route) =>
    route.fulfill({ status, contentType: 'text/plain', body: status === 200 ? '' : 'forbidden' }),
  );
}

test.describe('map unavailable alerts (N-11)', () => {
  for (const viewport of VIEWPORTS) {
    const size = `${viewport.width}x${viewport.height}`;

    test(`/map style 403 shows a visible alert at ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await blockExternal(page);
      await mockApi(page, { signedIn: true });
      await fulfillStyle(page, null, 403);
      await page.goto('/map');
      await expect(page).toHaveURL(/\/map$/);
      const alert = page.getByTestId('map-page-map-unavailable');
      await expect(alert).toBeVisible({ timeout: 10_000 });
      await expect(alert).toHaveAttribute('role', 'alert');
      await expect(alert).toContainText(/couldn't load/i);
    });

    test(`/map takes the map back when the style loads on the map's retry at ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await blockExternal(page);
      await mockApi(page, { signedIn: true });
      let styleRequests = 0;
      await page.route(/^https:\/\/api\.maptiler\.com\/maps\/[^/]+\/style\.json/, (route) => {
        styleRequests += 1;
        return styleRequests === 1
          ? route.fulfill({ status: 403, contentType: 'application/json', body: 'forbidden' })
          : route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify(STYLE_NO_TILES),
            });
      });
      await page.goto('/map');
      await expect(page.getByTestId('map-page-map-unavailable')).toBeVisible({ timeout: 10_000 });

      await page.getByRole('button', { name: 'Load the map again' }).click();

      await expect(page.getByTestId('map-page-map-unavailable')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Load the map again' })).toHaveCount(0);
      expect(styleRequests).toBe(2);
    });

    test(`/explore takes the map back when the style loads on the map's retry at ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await blockExternal(page);
      await mockApi(page, { signedIn: false });
      let styleRequests = 0;
      await page.route(/^https:\/\/api\.maptiler\.com\/maps\/[^/]+\/style\.json/, (route) => {
        styleRequests += 1;
        return styleRequests === 1
          ? route.fulfill({ status: 403, contentType: 'application/json', body: 'forbidden' })
          : route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify(STYLE_NO_TILES),
            });
      });
      await page.goto('/explore');
      await expect(page.getByTestId('public-explore-map-unavailable')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('municipal-facility-marker')).toHaveCount(0);

      // A click that lands proves that the page's own top controls do not cover the button.
      const retry = page.getByRole('button', { name: 'Load the map again' });
      await expect(retry).toBeInViewport({ ratio: 1 });
      await retry.click();

      await expect(page.getByTestId('public-explore-map-unavailable')).toHaveCount(0);
      await expect(page.getByTestId('public-explore-list-fallback')).toHaveCount(0);
      await expect(page.getByTestId('municipal-facility-marker')).toBeInViewport({ ratio: 1 });
      await expect(retry).toHaveCount(0);
      expect(styleRequests).toBe(2);
    });

    test(`/explore tile 403 shows a recoverable notice and keeps markers at ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await blockExternal(page);
      await mockApi(page, { signedIn: false });
      await fulfillStyle(page, STYLE_WITH_TILES, 200);
      await fulfillTiles(page, 403);
      await page.goto('/explore');
      await expect(page).toHaveURL(/\/explore$/);
      const notice = page.getByTestId('map-tile-degraded-notice');
      await expect(notice).toBeVisible({ timeout: 10_000 });
      await expect(notice).toHaveAttribute('role', 'status');
      await expect(page.getByRole('button', { name: /retry/i })).toBeVisible();
      await expect(page.getByTestId('municipal-facility-marker')).toBeVisible();
      await expect(page.getByTestId('public-explore-map-unavailable')).toHaveCount(0);
      await expect(page.getByTestId('public-explore-list-fallback')).toHaveCount(0);
    });

    test(`successful map style load does not false-alert at ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await blockExternal(page);
      await mockApi(page, { signedIn: true });
      await fulfillStyle(page, STYLE_NO_TILES, 200);
      await page.goto('/map');
      await expect(page).toHaveURL(/\/map$/);
      await expect(page.getByRole('region', { name: /Interactive parking discovery map/i })).toBeVisible();
      await expect(page.getByTestId('map-page-map-unavailable')).toHaveCount(0);
      await page.waitForTimeout(1_500);
      await expect(page.getByTestId('map-page-map-unavailable')).toHaveCount(0);
    });

    test(`successful explore style load does not false-alert at ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await blockExternal(page);
      await mockApi(page, { signedIn: false });
      await fulfillStyle(page, STYLE_NO_TILES, 200);
      await page.goto('/explore');
      await expect(page).toHaveURL(/\/explore$/);
      await expect(page.getByRole('region', { name: /public parking map/i })).toBeVisible();
      await expect(page.getByTestId('public-explore-map-unavailable')).toHaveCount(0);
      await page.waitForTimeout(1_500);
      await expect(page.getByTestId('public-explore-map-unavailable')).toHaveCount(0);
    });

    test(`isolated transient tile error does not false-alert explore at ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await blockExternal(page);
      await mockApi(page, { signedIn: false });
      await fulfillStyle(page, STYLE_WITH_TILES, 200);
      let tileHits = 0;
      await page.route(/^https:\/\/api\.maptiler\.com\/tiles\/n11-synthetic\//, async (route) => {
        tileHits += 1;
        if (tileHits <= 1) {
          return route.fulfill({ status: 403, contentType: 'text/plain', body: 'forbidden' });
        }
        // 1x1 PNG
        const png = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          'base64',
        );
        return route.fulfill({ status: 200, contentType: 'image/png', body: png });
      });
      await page.goto('/explore');
      await expect(page).toHaveURL(/\/explore$/);
      await expect(page.getByRole('region', { name: /public parking map/i })).toBeVisible();
      await page.waitForTimeout(2_000);
      await expect(page.getByTestId('public-explore-map-unavailable')).toHaveCount(0);
    });
  }
});

/** LK-8. These need public Explore, which is on in this server only. */
test.describe('public Explore in little room', () => {
  test('/explore scrolls to the share button below the list in a short window', async ({ page }) => {
    // A phone on its side, or a 1280x720 window with text at 200 %.
    await page.setViewportSize({ width: 640, height: 360 });
    await blockExternal(page);
    await mockApi(page, { signedIn: false });
    const [facility] = EXPLORE_FACILITIES.facilities;
    await page.route('**/api/v1/public/explore/facilities**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...EXPLORE_FACILITIES,
          facilities: [1, 2, 3, 4, 5].map((n) => ({ ...facility, id: `fac-n11-${n}` })),
        }),
      }),
    );
    await fulfillStyle(page, null, 403);
    await page.goto('/explore');
    await expect(page.getByTestId('public-explore-list-fallback')).toBeVisible({ timeout: 10_000 });
    const share = page.getByTestId('public-explore-contribute-cta');
    await expect(share).not.toBeInViewport({ ratio: 1 });
    // The wheel, not scrollIntoView: a script can also scroll what a reader cannot.
    await page.getByTestId('public-explore-map-unavailable').hover();
    await page.mouse.wheel(0, 600);
    await expect(share).toBeInViewport({ ratio: 1 });
  });

  // A phone, one on its side below and from the `md` width on, and enlarged text, which leaves the map its part.
  for (const [width, height, textSize] of [[360, 520, 16], [740, 360, 16], [802, 293, 16], [360, 640, 32]] as const) {
    test(`the card of a car park stays in reach with its credits shut and open at ${width}x${height}, text ${textSize} px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const session = await page.context().newCDPSession(page);
      await session.send('Page.setFontSizes', { fontSizes: { standard: textSize, fixed: textSize } });
      await blockExternal(page);
      await mockApi(page, { signedIn: false });
      const [facility] = EXPLORE_FACILITIES.facilities;
      await page.route('**/api/v1/public/explore/facilities**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            facilities: ['East', 'West'].map((word, index) => ({
              ...facility,
              id: `fac-n11-${word}`,
              displayName: `${word} Garage`,
              longitude: facility.longitude - index * 0.02,
              facilityType: 'OFF_STREET',
              operatorName: 'Test Operator',
              // The highest card: a source with credits, the hours and a payment.
              sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
              openingHours: { opens: '08:00', closes: '22:00' },
              paid: true,
              firstFreeMinutes: 15,
              capacityTotal: 400,
              availableSpaces: 142,
              availabilityFreshness: 'LIVE',
              dataUpdatedAt: new Date().toISOString(),
              accessClassification: 'PUBLIC',
            })),
            municipalTotalInScope: 2,
            municipalHiddenCount: 0,
            communitySpotCountInScope: null,
          }),
        }),
      );
      await fulfillStyle(page, STYLE_NO_TILES, 200);
      await page.goto('/explore');

      const card = page.getByTestId('selected-municipal-facility-preview');
      const choose = async (name: RegExp) => {
        const marker = page.getByRole('button', { name });
        await marker.focus();
        await marker.press('Enter');
      };
      // The wheel, not scrollIntoView: a script can also scroll what a reader cannot.
      const wheelTo = async (part: Locator, step: number) => {
        await card.hover();
        await expect(async () => {
          await page.mouse.wheel(0, step);
          await expect(part).toBeInViewport({ ratio: 1, timeout: 100 });
        }).toPass({ intervals: [50], timeout: 8_000 });
      };

      await choose(/East Garage/);
      await expect(card).toContainText('08:00–22:00');
      await expect(card).toContainText('First 15 min free');
      const close = card.getByRole('button', { name: 'Close preview' });
      await expect(close).toBeInViewport({ ratio: 1 });
      const credits = card.locator('details');
      const summary = credits.locator('summary');
      await wheelTo(summary, 40);
      await summary.click();
      const links = credits.getByRole('link');
      await expect(links).toHaveCount(3);
      for (const target of [summary, ...(await links.all())]) {
        const { height: targetHeight } = (await target.boundingBox())!;
        expect.soft(targetHeight, `height of "${await target.textContent()}"`).toBeGreaterThanOrEqual(24);
      }

      await wheelTo(links.last(), 40);
      await wheelTo(card.getByText('East Garage', { exact: true }), -40);
      await wheelTo(close, -40);

      // Scrolled to its end, the card starts at the title again for the next car park.
      await wheelTo(card.getByTestId('municipal-facility-view-details'), 40);
      await choose(/West Garage/);
      await expect(card.getByText('West Garage', { exact: true })).toBeInViewport({ ratio: 1 });

      await close.click();
      await expect(card).toHaveCount(0);
    });
  }

  for (const [width, height] of [[320, 640], [640, 360]] as const) {
    test(`the suggestions of the search can be read and pressed with text at 200 % at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      // Chromium's setting "Font size", which moves the root font size and the rem of the media queries.
      const session = await page.context().newCDPSession(page);
      await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 32 } });
      await blockExternal(page);
      await mockApi(page, { signedIn: false });
      await page.route('**/api/v1/public/geocoding/search**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            results: ['Pier', 'Market', 'Stadium', 'Coast Park', 'Hospital'].map((word, index) => ({
              id: `place-${index}`,
              displayName: `Testingtown ${word}, Test City`,
              primary: `Testingtown ${word}`,
              secondary: 'Test City',
              province: 'Test City',
              lat: 41.02 + index / 100,
              lng: 28.98,
            })),
          }),
        }),
      );
      await fulfillStyle(page, STYLE_NO_TILES, 200);
      await page.goto('/explore');
      const field = page.getByRole('combobox');
      await field.fill('Test');
      const options = page.getByRole('option');
      await expect(options).toHaveCount(5);
      // Not cut off below the field, and no name cut before the word that tells it from the others.
      await expect(options.first()).toBeInViewport({ ratio: 1 });
      const cut = await options.locator('span').evaluateAll((lines) =>
        lines.filter((line) => line.scrollHeight > line.clientHeight + 1).map((line) => line.textContent),
      );
      expect(cut).toEqual([]);
      // The arrow keys keep the highlighted one in view, with the mouse resting over the list too.
      await options.first().hover();
      for (const index of [1, 2, 3, 4]) {
        await field.press('ArrowDown');
        await expect(options.nth(index)).toHaveAttribute('aria-selected', 'true');
        await expect(options.nth(index)).toBeInViewport({ ratio: 0.95 });
      }
      await page.waitForTimeout(300);
      await expect(options.last()).toHaveAttribute('aria-selected', 'true');
      for (let press = 0; press < 4; press += 1) await field.press('ArrowUp');
      await expect(options.first()).toBeInViewport({ ratio: 0.95 });

      // The wheel reaches the last one, and a press on it lands: no script scrolls for the reader.
      await options.first().hover();
      await page.mouse.wheel(0, 1_000);
      const last = options.last();
      await expect(last).toBeInViewport({ ratio: 0.95 });
      const box = (await last.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(field).toHaveValue(/Hospital/);
    });
  }
});
