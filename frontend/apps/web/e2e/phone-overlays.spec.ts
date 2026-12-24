import { expect, test, type Locator, type Page } from '@playwright/test';
import { mockSignedInSession } from './fixtures/session';

/**
 * At 360x740 the map's floating parts share a small screen: the top control row with the search
 * centre line and the "Search this area" pill, the cards above the collapsed sheet ("I parked",
 * a selected spot), a toast, and the offline banner. None of them may cover another's text or
 * controls, and the offline banner may not cover the controls of an ordinary page either.
 *
 * Toasts and cards take taps, so `elementFromPoint` finds whatever lies on top of a point. The
 * offline banner takes none (it only informs), so it is checked by its box instead.
 *
 * The size is set here, so the desktop project runs the phone layout too.
 */

const PHONE = { width: 360, height: 740 };
const CENTER = { lat: 41.01, lng: 28.97 };

const spots = Array.from({ length: 6 }, (_, index) => {
  const serial = String(index + 1).padStart(12, '0');
  return {
    id: `0b8f6c3a-0000-4000-8000-${serial}`,
    mediaId: `0b8f6c3a-0000-4000-9000-${serial}`,
    // Far enough apart that selecting the last one moves the map away from the search centre.
    latitude: CENTER.lat + index * 0.004,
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

async function installMocks(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('parkio.locale', 'en');
  });
  await page.route(/openstreetmap\.org|api\.maptiler\.com|fonts\.(googleapis|gstatic)\.com/, (route) =>
    route.abort(),
  );
  const json = (data: unknown) => ({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(data),
  });
  await page.route('**/api/v1/parking/spots/nearby**', (route) => route.fulfill(json(spots)));
  await page.route('**/api/v1/parking/sessions/active', (route) => route.fulfill({ status: 204 }));
  await page.route('**/api/v1/notifications/me*', (route) => route.fulfill(json([])));
  await page.route('**/api/v1/notifications/me/unread-count', (route) =>
    route.fulfill(json({ count: 0 })),
  );
  await mockSignedInSession(page);
}

/**
 * Holds every ResizeObserver callback while `window.__holdResizeObservers` is set and runs them when
 * `window.__releaseResizeObservers()` is called. The page then shows what it shows before its
 * observers have answered, which a slow phone or a busy runner can otherwise catch now and then.
 */
async function installResizeObserverHold(page: Page) {
  await page.addInitScript(() => {
    type HoldWindow = Window & { __holdResizeObservers?: boolean; __releaseResizeObservers?: () => void };
    const holder = window as HoldWindow;
    const Native = window.ResizeObserver;
    const held: Array<() => void> = [];
    holder.__holdResizeObservers = false;
    window.ResizeObserver = class extends Native {
      constructor(callback: ResizeObserverCallback) {
        super((entries, observer) => {
          if (holder.__holdResizeObservers) held.push(() => callback(entries, observer));
          else callback(entries, observer);
        });
      }
    };
    holder.__releaseResizeObservers = () => {
      holder.__holdResizeObservers = false;
      for (const run of held.splice(0)) run();
    };
  });
}

/** What the browser reports while the device has no network (the requests themselves are mocked). */
async function goOffline(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    window.dispatchEvent(new Event('offline'));
  });
}

/**
 * The parts inside `scopes` that show text or take input and lie under another of the scopes at
 * one of five points (the centre and four corners just inside the part as it shows), with what lies
 * on top instead. A part shows where a scrolling box of its scope does not hide it: a card scrolled
 * out of the card stack is not covered by whatever lies there instead.
 */
async function coveredParts(page: Page, scopes: string[]) {
  return page.evaluate((selectors) => {
    const describe = (element: Element) =>
      `${element.tagName.toLowerCase()} "${(element.getAttribute('aria-label') ?? element.textContent ?? '').trim().slice(0, 40)}"`;
    const shown = (element: Element, scope: Element) => {
      let { left, top, right, bottom } = element.getBoundingClientRect();
      for (let box = element.parentElement; box && box !== scope.parentElement; box = box.parentElement) {
        const { overflowY } = getComputedStyle(box);
        if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
        const view = box.getBoundingClientRect();
        left = Math.max(left, view.left);
        top = Math.max(top, view.top);
        right = Math.min(right, view.right);
        bottom = Math.min(bottom, view.bottom);
      }
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    };
    const covered: string[] = [];
    const scopes = selectors.flatMap((selector) => [...document.querySelectorAll(selector)]);
    for (const scope of scopes) {
      const parts = [...scope.querySelectorAll('a, button, input, h2, h3, p')].filter((element) => {
        // Chromium keeps a box for the text that a closed <details> hides.
        if (!element.checkVisibility()) return false;
        const box = shown(element, scope);
        return box.width > 4 && box.height > 4 && getComputedStyle(element).visibility !== 'hidden';
      });
      for (const part of parts) {
        const box = shown(part, scope);
        const points = [
          [box.left + box.width / 2, box.top + box.height / 2],
          [box.left + 2, box.top + 2],
          [box.right - 2, box.top + 2],
          [box.left + 2, box.bottom - 2],
          [box.right - 2, box.bottom - 2],
        ];
        for (const [x, y] of points) {
          if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
          const hit = document.elementFromPoint(x, y);
          const other = scopes.find((element) => element !== scope && hit && element.contains(hit));
          if (hit && other && !part.contains(hit)) {
            covered.push(`${describe(part)} at ${Math.round(x)},${Math.round(y)} under ${hit ? describe(hit) : 'nothing'}`);
            break;
          }
        }
      }
    }
    return covered;
  }, scopes);
}

/**
 * Controls and text of the page whose box meets the offline banner's box. What is scrolled out of its
 * scrolling box (the results in the collapsed sheet) does not show, wherever its box would lie.
 */
async function controlsUnderBanner(page: Page) {
  return page.evaluate(() => {
    const banner = document.querySelector('[data-testid="offline-banner"]');
    if (!banner) return ['no banner'];
    const shown = banner.firstElementChild?.getBoundingClientRect() ?? banner.getBoundingClientRect();
    const scrolledOut = (control: Element, box: DOMRect) => {
      for (let parent = control.parentElement; parent; parent = parent.parentElement) {
        const { overflowY } = getComputedStyle(parent);
        if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
        const view = parent.getBoundingClientRect();
        if (box.bottom <= view.top || box.top >= view.bottom) return true;
      }
      return false;
    };
    return [...document.querySelectorAll('a, button, input, select, textarea, [role="combobox"], h1, h2, p')]
      .filter((control) => !banner.contains(control))
      .filter((control) => {
        const box = control.getBoundingClientRect();
        const style = getComputedStyle(control);
        if (box.width === 0 || box.height === 0 || style.visibility === 'hidden' || control.closest('.sr-only')) {
          return false;
        }
        if (scrolledOut(control, box)) return false;
        return box.left < shown.right && box.right > shown.left && box.top < shown.bottom && box.bottom > shown.top;
      })
      .map((control) => `${control.tagName.toLowerCase()} "${(control.getAttribute('aria-label') ?? control.textContent ?? '').trim().slice(0, 40)}"`);
  });
}

/** A toast slides in from above: wait until it has stopped where it stays. */
async function toastSettled(page: Page) {
  let previous = Number.NaN;
  await expect
    .poll(
      async () => {
        const top = await page.locator('[data-sonner-toast]').first().evaluate((toast) => toast.getBoundingClientRect().top);
        const still = top === previous;
        previous = top;
        return still;
      },
      { intervals: [200], timeout: 5_000 },
    )
    .toBe(true);
}

/** Presses "I parked" with a position found and a server that cannot save it, which it answers with a toast. */
async function pressParkedForToast(page: Page) {
  await page.route('**/api/v1/parking/sessions', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'INTERNAL_ERROR', message: 'Internal error', traceId: 'e2e' }),
    }),
  );
  await page.evaluate(({ lat, lng }) => {
    navigator.geolocation.getCurrentPosition = (found) =>
      found({ coords: { latitude: lat, longitude: lng, accuracy: 10 } } as GeolocationPosition);
  }, CENTER);
  await page.getByRole('button', { name: /start a parking session/i }).click();
  await expect(page.locator('[data-sonner-toast]')).toBeVisible();
  await toastSettled(page);
}

const MAP_PARTS = [
  '[data-testid="map-phone-top-overlay"]',
  '[data-testid="map-phone-card-stack"]',
  '[data-sonner-toaster]',
];

test.describe('floating parts at 360x740', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(PHONE);
    await installMocks(page);
    await installResizeObserverHold(page);
  });

  test('on /map the pill, the cards and a toast leave each other uncovered, offline too', async ({ page }) => {
    await page.goto(`/map?lat=${CENTER.lat}&lng=${CENTER.lng}`);
    await expect(page.getByRole('button', { name: /Search results, half/ })).toBeVisible({ timeout: 15_000 });

    // A result far from the centre: the sheet collapses, its card shows and the map moves to it.
    const showLast = page.getByRole('button', { name: 'Show 6 Harbour Road on map', exact: true });
    await showLast.focus();
    await showLast.press('Enter');
    await expect(page.getByRole('link', { name: 'View spot details' })).toBeVisible();
    await expect(page.getByTestId('map-search-this-area')).toBeVisible();
    await expect(page.getByRole('button', { name: /start a parking session/i })).toBeVisible();
    // Every tile request is refused, so the tile notice comes too, in the top overlay: each check
    // below waits for it rather than catching it only when it came in time.
    const tileNotice = page.getByTestId('map-tile-degraded-notice');
    await expect(tileNotice).toBeVisible({ timeout: 15_000 });
    expect(await coveredParts(page, MAP_PARTS), 'pill, tile notice and cards').toEqual([]);

    await pressParkedForToast(page);
    await expect(tileNotice).toBeVisible();
    expect(await coveredParts(page, MAP_PARTS), 'with a toast').toEqual([]);

    // WEBX-03: the banner takes its room at the top in the commit that shows it, and the overlay moves
    // down at once. The toast and the cards must move with it in that frame, not when the overlay's
    // ResizeObserver answers: the observers are held while the banner comes, which is the moment a
    // check right after it could catch now and then.
    await page.evaluate(() => {
      (window as Window & { __holdResizeObservers?: boolean }).__holdResizeObservers = true;
    });
    await goOffline(page);
    await expect(page.getByTestId('offline-banner')).toBeVisible();
    await expect(tileNotice).toBeVisible();
    expect(await controlsUnderBanner(page), 'offline').toEqual([]);
    expect(await coveredParts(page, MAP_PARTS), 'offline, with a toast, before the observers answer').toEqual([]);

    await page.evaluate(() => {
      (window as Window & { __releaseResizeObservers?: () => void }).__releaseResizeObservers?.();
    });
    await toastSettled(page);
    await expect(tileNotice).toBeVisible();
    expect(await coveredParts(page, MAP_PARTS), 'offline, with a toast').toEqual([]);
  });

  test('on /map a toast leaves the cards uncovered with text at 200 % on a 320 px phone', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    // Chromium's setting "Font size", which moves the root font size and the rem of the media queries.
    const session = await page.context().newCDPSession(page);
    await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 32 } });
    await page.goto(`/map?lat=${CENTER.lat}&lng=${CENTER.lng}`);
    const handle = page.getByRole('button', { name: /Search results, half/ });
    await expect(handle).toBeVisible({ timeout: 15_000 });
    await handle.press('ArrowDown');
    await expect(page.getByRole('button', { name: /start a parking session/i })).toBeVisible();
    await pressParkedForToast(page);
    // Taller than the room of a toast of two lines at the normal text size.
    expect((await page.locator('[data-sonner-toast]').boundingBox())!.height).toBeGreaterThan(88);
    expect(await coveredParts(page, MAP_PARTS), 'with a toast').toEqual([]);
  });

  test('a message with a button keeps the width for its words, with text at 200 % on a 320 px phone', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const session = await page.context().newCDPSession(page);
    await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 32 } });
    await page.goto(`/map?lat=${CENTER.lat}&lng=${CENTER.lng}`);
    await expect(page.getByRole('button', { name: /Search results, half/ })).toBeVisible({ timeout: 15_000 });
    await page.evaluate(async () => {
      const { showErrorWithReload } = await import('/src/lib/toast.ts');
      showErrorWithReload('This part of Parkio could not be loaded.', 'Reload');
    });
    const toast = page.locator('[data-sonner-toast]');
    await expect(toast).toBeVisible();
    await toastSettled(page);

    const whole = (await toast.boundingBox())!;
    const words = (await toast.locator('[data-title]').boundingBox())!;
    const button = (await toast.getByRole('button', { name: 'Reload' }).boundingBox())!;
    expect(words.width).toBeGreaterThan(whole.width * 0.6);
    expect(button.y).toBeGreaterThanOrEqual(words.y + words.height);
    expect(button.x + button.width).toBeLessThanOrEqual(whole.x + whole.width);
  });

  test('on /map "I parked" keeps its button in view above a selected spot while a toast shows', async ({ page }) => {
    // WEBX-07 (WMAP-27): a toast moves the cards down by its room. While a place is selected, "I parked"
    // keeps one row, so its button and the spot's details link both lie inside the cards' room, which
    // does not scroll.
    await page.goto(`/map?lat=${CENTER.lat}&lng=${CENTER.lng}`);
    await expect(page.getByRole('button', { name: /Search results, half/ })).toBeVisible({ timeout: 15_000 });

    const showLast = page.getByRole('button', { name: 'Show 6 Harbour Road on map', exact: true });
    await showLast.focus();
    await showLast.press('Enter');
    const details = page.getByRole('link', { name: 'View spot details' });
    await expect(details).toBeVisible();
    await expect(page.getByTestId('map-search-this-area')).toBeVisible();

    await pressParkedForToast(page);

    const scroller = page.getByTestId('map-phone-card-stack').locator('> div');
    const park = page.getByTestId('park-here-cta');
    const where = async (part: Locator) => {
      const view = await scroller.boundingBox();
      const box = await part.boundingBox();
      if (!view || !box) return 'no boxes';
      if (box.y < view.y - 0.5) return `top ${box.y} above the cards' top ${view.y}`;
      const bottom = view.y + view.height;
      if (box.y + box.height > bottom + 0.5) return `bottom ${box.y + box.height} below the cards' bottom ${bottom}`;
      return 'inside';
    };
    expect(await where(park), 'the "I parked" button').toBe('inside');
    expect(await where(details), 'the details link').toBe('inside');
    expect(await scroller.evaluate((element) => element.scrollHeight <= element.clientHeight), 'the cards fit').toBe(true);
    expect(await coveredParts(page, MAP_PARTS), 'with a toast').toEqual([]);
  });

  for (const [locale, show, detailsLink, wayButton] of [
    ['en', 'Show 6 Harbour Road on map', 'View spot details', /^Directions:/],
    ['tr', '6 Harbour Road konumunu haritada göster', 'Park yeri detaylarını gör', /^Yol tarifi:/],
  ] as const) {
    test(`on /map the way to a selected spot takes no row of its own (${locale})`, async ({ page }) => {
      await page.addInitScript((value) => localStorage.setItem('parkio.locale', value), locale);
      await page.goto(`/map?lat=${CENTER.lat}&lng=${CENTER.lng}`);
      const showLast = page.getByRole('button', { name: show, exact: true });
      await showLast.focus();
      await showLast.press('Enter');
      const details = page.getByRole('link', { name: detailsLink });
      await expect(details).toBeVisible();
      const way = await page.getByRole('button', { name: wayButton }).elementHandle();
      // Both in one look at the page: the card still moves in.
      const [detailsRow, wayRow] = await details.evaluate(
        (link, button) => [link, button!].map((part) => part.getBoundingClientRect()).map(({ top, bottom }) => ({ top, bottom })),
        way,
      );
      expect(wayRow).toEqual(detailsRow);
    });
  }

  test('on /map a selected spot keeps its details link in view when the cards outgrow their room', async ({ page }) => {
    // WMAP-27: a shorter screen, where "I parked" and the selected spot's card are taller than the
    // room between the top controls and the sheet, so the cards scroll. The spot's card comes last.
    await page.setViewportSize({ width: PHONE.width, height: 520 });
    await page.goto(`/map?lat=${CENTER.lat}&lng=${CENTER.lng}`);
    await expect(page.getByRole('button', { name: /Search results, half/ })).toBeVisible({ timeout: 15_000 });

    const showLast = page.getByRole('button', { name: 'Show 6 Harbour Road on map', exact: true });
    await showLast.focus();
    await showLast.press('Enter');
    const details = page.getByRole('link', { name: 'View spot details' });
    await expect(details).toBeVisible();
    // The pill shows once the map has moved to the spot, after the card: it takes room from the cards.
    await expect(page.getByTestId('map-search-this-area')).toBeVisible();

    const scroller = page.getByTestId('map-phone-card-stack').locator('> div');
    // The cards' room follows the top controls as they settle, so the boxes are read until the link
    // lies inside the scrolled cards (or the time runs out with where it lay last).
    await expect
      .poll(
        async () => {
          const view = await scroller.boundingBox();
          const link = await details.boundingBox();
          if (!view || !link) return 'no boxes';
          if (link.y < view.y - 0.5) return `link top ${link.y} above the cards' top ${view.y}`;
          const bottom = view.y + view.height;
          if (link.y + link.height > bottom + 0.5) return `link bottom ${link.y + link.height} below the cards' bottom ${bottom}`;
          return 'inside';
        },
        { message: 'the details link inside the scrolled cards', timeout: 5_000 },
      )
      .toBe('inside');
    expect(await scroller.evaluate((element) => element.scrollHeight > element.clientHeight), 'the cards scroll').toBe(true);
  });

  for (const path of ['/profile', '/upload']) {
    test(`the offline banner leaves the controls of ${path} uncovered`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('main h1').first()).toBeVisible({ timeout: 15_000 });

      await goOffline(page);
      await expect(page.getByTestId('offline-banner')).toBeVisible();
      expect(await controlsUnderBanner(page)).toEqual([]);
    });
  }
});

test.describe('the offline banner on signed-out pages at 360x740', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.addInitScript(() => {
      localStorage.setItem('parkio.locale', 'en');
    });
    await page.route(/openstreetmap\.org|api\.maptiler\.com|fonts\.(googleapis|gstatic)\.com/, (route) =>
      route.abort(),
    );
    await page.route('**/api/v1/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/public/explore/facilities')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            facilities: [],
            municipalTotalInScope: 0,
            municipalHiddenCount: 0,
            communitySpotCountInScope: null,
          }),
        });
      }
      return route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'INVALID_TOKEN', message: 'No session' }),
      });
    });
  });

  for (const path of ['/explore', '/login', '/register', '/privacy', '/terms']) {
    test(`leaves the controls of ${path} uncovered`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.locator('h1').first()).toBeAttached({ timeout: 15_000 });
      await page.waitForLoadState('networkidle');

      await goOffline(page);
      await expect(page.getByTestId('offline-banner')).toBeVisible();
      expect(await controlsUnderBanner(page)).toEqual([]);
    });
  }
});
