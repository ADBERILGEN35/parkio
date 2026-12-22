import { expect, test, type Page } from '@playwright/test';
import { mockSignedInSession } from './fixtures/session';

/**
 * On a phone /map is one fixed view: the search field, the map and the results sheet over it. Nothing a
 * user does in the sheet may move that view. A box whose overflow is only hidden can still be scrolled by
 * a focus or by a script, and once it was, the search field and the map were out of the viewport with no
 * way to bring them back.
 *
 * The width is set here, so the desktop project runs the phone layout too.
 */

const PHONE = { width: 360, height: 800 };
const CENTER = { lat: 41.01, lng: 28.97 };
const SPOT_COUNT = 12;

/** More cards than the half-open sheet shows, the nearest first. */
const spots = Array.from({ length: SPOT_COUNT }, (_, index) => {
  const serial = String(index + 1).padStart(12, '0');
  return {
    id: `0b8f6c3a-0000-4000-8000-${serial}`,
    mediaId: `0b8f6c3a-0000-4000-9000-${serial}`,
    latitude: CENTER.lat + index * 0.0003,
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
const LAST_ADDRESS = `${SPOT_COUNT} Harbour Road`;

async function installMocks(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('parkio.locale', 'en');
  });
  // Tiles and fonts stay offline: the layout under test does not depend on them.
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

/** Every scroll position that can move the view, and where its fixed parts lie. */
async function viewPlacement(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element | null) => {
      if (!element) return 'missing';
      const rect = element.getBoundingClientRect();
      return [rect.left, rect.top, rect.width, rect.height].map(Math.round).join(',');
    };
    const canvas = document.querySelector('.maplibregl-canvas');
    // The page's own box: the nearest fixed ancestor of the map.
    let pageBox = canvas?.parentElement ?? null;
    while (pageBox && getComputedStyle(pageBox).position !== 'fixed') pageBox = pageBox.parentElement;
    return {
      windowScroll: `${window.scrollX},${window.scrollY}`,
      pageBoxScroll: pageBox ? `${pageBox.scrollLeft},${pageBox.scrollTop}` : 'missing',
      documentWiderThanViewport: document.documentElement.scrollWidth > window.innerWidth,
      searchField: box(document.querySelector('[role="combobox"]')),
      map: box(canvas),
    };
  });
}

/**
 * The sheet snaps in 280 ms and a smooth scroll takes about as long: poll until the layout has not
 * moved for longer than that, then read it once more to make sure it stayed there.
 */
async function settledPlacement(page: Page) {
  let previous: string | null = null;
  let unchangedReads = 0;
  await expect
    .poll(
      async () => {
        const current = JSON.stringify(await viewPlacement(page));
        unchangedReads = current === previous ? unchangedReads + 1 : 0;
        previous = current;
        return unchangedReads;
      },
      { intervals: [150], timeout: 5_000 },
    )
    .toBeGreaterThanOrEqual(2);
  const settled = await viewPlacement(page);
  expect(JSON.stringify(settled)).toBe(previous);
  return settled;
}

test.describe('/map on a phone', () => {
  test('stays in place while the results sheet is opened, focused and used', async ({ page }) => {
    await page.setViewportSize(PHONE);
    await installMocks(page);
    await page.goto(`/map?lat=${CENTER.lat}&lng=${CENTER.lng}`);

    // The search the URL describes opens the sheet half-way.
    await expect(page.getByRole('button', { name: /Search results, half/ })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole('heading', { name: `${SPOT_COUNT} spots` })).toBeVisible();
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();

    const atRest = await settledPlacement(page);
    expect(atRest).toMatchObject({
      windowScroll: '0,0',
      pageBoxScroll: '0,0',
      documentWiderThanViewport: false,
    });
    await expect(page.getByLabel('Search location')).toBeInViewport();

    // The focus moves into the sheet, to a card that starts below its visible half, as Tab takes it there.
    const showLast = page.getByRole('button', { name: `Show ${LAST_ADDRESS} on map`, exact: true });
    await showLast.focus();
    await expect(showLast).toBeFocused();
    expect(await settledPlacement(page), 'with the focus on the last result').toEqual(atRest);

    // Selecting it collapses the sheet, and the focus goes to its card while the sheet still slides.
    await page.keyboard.press('Enter');
    const collapsedHandle = page.getByRole('button', { name: /Search results, collapsed/ });
    await expect(collapsedHandle).toBeVisible();
    await expect(page.getByRole('group', { name: `Selected spot: ${LAST_ADDRESS}`, exact: true })).toBeFocused();
    await expect(page.getByRole('link', { name: 'View spot details' })).toBeVisible();
    expect(await settledPlacement(page), 'after a result was selected in the sheet').toEqual(atRest);
    await expect(collapsedHandle).toBeInViewport();

    // A marker selects its card, which lies in the collapsed sheet below the view.
    const marker = page.getByRole('button', { name: /^Community parking spot near 1 Harbour Road,/ });
    await marker.focus();
    await marker.press('Enter');
    await expect(marker).toHaveAttribute('aria-pressed', 'true');
    expect(await settledPlacement(page), 'after a marker was selected').toEqual(atRest);

    // Fully open, with the focus back in the list.
    await collapsedHandle.press('Home');
    await expect(page.getByRole('button', { name: /Search results, expanded/ })).toBeVisible();
    await showLast.focus();
    expect(await settledPlacement(page), 'with the sheet fully open').toEqual(atRest);
    await expect(page.getByLabel('Search location')).toBeInViewport();
  });
});
