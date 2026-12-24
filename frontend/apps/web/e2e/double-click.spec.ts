import { expect, test, type Locator, type Page } from '@playwright/test';
import { mockSignedInSession } from './fixtures/session';
import { fillPhotoAndPlace } from './fixtures/wizard';

/**
 * A double click, or a double tap on a phone: the second half falls on what the first one has brought to that place.
 * It answers no question that nobody has read, and presses nothing on the card that comes next.
 */

const ONE_PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const SPOT_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964aa';
const PLACE = { latitude: 38.4237, longitude: 27.1428 };
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

let finger: boolean;
/** The commands that the page has sent, by their last word. */
let sent: string[];
/** The time of the last press, in milliseconds. */
let now: number;
let recordRuns: boolean;
let ownSpot: boolean;

test.beforeEach(async ({ page, hasTouch }) => {
  finger = hasTouch;
  sent = [];
  now = 0;
  recordRuns = true;
  const record = {
    id: '6f9619ff-8b86-4d01-b42d-00cf4fc964bb',
    status: 'ACTIVE',
    parkingSource: 'MANUAL',
    startedAt: minutesFromNow(-90),
    endedAt: null,
    ...PLACE,
    estimatedFee: null,
    lastConfirmedAt: null,
    completionType: null,
  };
  const spot = {
    id: SPOT_ID,
    mediaId: '6f9619ff-8b86-4d01-b42d-00cf4fc964cc',
    ...PLACE,
    addressText: 'Konak',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    confidenceScore: 50,
    verificationCount: 0,
    filledReportCount: 0,
    communityWarning: null,
    endReason: null,
    expiresAt: minutesFromNow(50),
    createdAt: minutesFromNow(-10),
    updatedAt: minutesFromNow(-10),
  };

  await page.setViewportSize(finger ? { width: 360, height: 740 } : { width: 1280, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem('parkio.locale', 'tr');
    // The time between two presses is the test's, however slow the machine is.
    Object.defineProperty(MouseEvent.prototype, 'timeStamp', { get: () => Reflect.get(window, 'now') as number });
    navigator.geolocation.getCurrentPosition = (found) => {
      const coords = { latitude: 38.4242, longitude: 27.1433, accuracy: 20 };
      setTimeout(() => found({ coords, timestamp: Date.now() } as GeolocationPosition));
    };
  });
  await page.route((url) => url.hostname !== 'localhost', (route) =>
    new URL(route.request().url()).pathname.endsWith('.png')
      ? route.fulfill({ contentType: 'image/png', body: ONE_PIXEL })
      : route.abort(),
  );
  await page.route('**/api/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, '');
    const word = path.split('/').at(-1)!;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.startsWith('/parking/') && route.request().method() !== 'GET') {
      sent.push(word);
      if (word !== 'cancel') return json(word === 'sessions' ? record : { ...spot, viewerOwnsSpot: ownSpot });
      recordRuns = false;
      return json({ ...record, status: 'CANCELLED', endedAt: minutesFromNow(0) });
    }
    if (path === '/parking/sessions/active') return recordRuns ? json(record) : route.fulfill({ status: 204 });
    if (path.startsWith('/parking/') && word === SPOT_ID) return json({ ...spot, viewerOwnsSpot: ownSpot });
    if (path === '/parking/spots/nearby' || path === '/notifications/me') return json([]);
    if (path === '/notifications/me/unread-count') return json({ count: 0 });
    return json({ code: 'NOT_MOCKED', message: path }, 404);
  });
  await mockSignedInSession(page);
});

type Place = { x: number; y: number };

/** What the last press has started is under way, and the page is at rest. */
const settle = (page: Page) => page.waitForTimeout(300);

/** A place on the control, `along` its width; the "yes" of a question comes up in the left part of its button. */
async function placeOn(page: Page, control: Locator, along = 0.15): Promise<Place> {
  await control.scrollIntoViewIfNeeded();
  await settle(page);
  const { x, y, width, height } = (await control.boundingBox())!;
  return { x: x + width * along, y: y + height / 2 };
}

/** Presses `after` so many milliseconds, as the first or the second half of a double click. */
async function press(page: Page, { x, y }: Place, half: 1 | 2, after = 1_000) {
  now += after;
  await page.evaluate((time) => Object.assign(window, { now: time }), now);
  if (finger) return page.touchscreen.tap(x, y);
  await page.mouse.move(x, y);
  await page.mouse.down({ clickCount: half });
  await page.mouse.up({ clickCount: half });
}

test('asks before it cancels a parking record', async ({ page }) => {
  await page.goto('/map');
  const place = await placeOn(page, page.getByTestId('active-parking-cancel'));
  const keep = page.getByTestId('active-parking-keep-session');

  await press(page, place, 1);
  await expect(keep).toBeFocused();
  await press(page, place, 2, 200);
  await settle(page);

  await expect(keep).toBeFocused();
  expect(sent).toEqual([]);

  // Pressed by itself.
  await press(page, await placeOn(page, page.getByTestId('active-parking-confirm-cancel')), 1);
  await expect.poll(() => sent).toEqual(['cancel']);
});

for (const { what, own, asks, yes } of [
  { what: 'takes a spot back', own: true, asks: 'Paylaşımı geri çek', yes: 'Geri çek' },
  { what: 'claims a spot', own: false, asks: 'Buraya park ettim', yes: 'Evet, buraya park ettim' },
]) {
  test(`asks before it ${what}`, async ({ page }) => {
    recordRuns = false;
    ownSpot = own;
    await page.goto(`/spots/${SPOT_ID}`);
    const place = await placeOn(page, page.getByRole('button', { name: asks, exact: true }));
    const answerYes = page.getByRole('button', { name: yes, exact: true });

    await press(page, place, 1);
    await expect(answerYes).toBeVisible();
    await press(page, place, 2, 200);
    await settle(page);

    await expect(answerYes).toBeVisible();
    expect(sent).toEqual([]);
  });
}

test('starts no parking record after the one that it has ended', async ({ page }) => {
  await page.goto('/map');
  await page.getByTestId('active-parking-cancel').click();
  const place = await placeOn(page, page.getByTestId('active-parking-confirm-cancel'), 0.5);
  const parkHere = page.getByTestId('park-here-cta');

  await press(page, place, 1);
  await expect(parkHere).toBeVisible();
  await settle(page);
  await press(page, place, 2, 200);
  await settle(page);
  expect(sent).toEqual(['cancel']);

  // Pressed by itself.
  await press(page, await placeOn(page, parkHere), 1);
  await expect.poll(() => sent).toEqual(['cancel', 'sessions']);
});

// On a phone of 360 px "all vehicles" of the third step lies where "Continue" of the second one was.
test('chooses nothing on the next step of the share form', async ({ page }) => {
  await page.goto('/upload');
  await fillPhotoAndPlace(page);
  await page.getByRole('button', { name: 'Geri' }).click();
  const place = await placeOn(page, page.getByRole('button', { name: 'Devam et' }), 0.5);
  const vehicles = page.getByRole('group', { name: 'Uygun araç türleri' });

  await press(page, place, 1);
  await expect(vehicles).toBeVisible();
  await settle(page);
  await press(page, place, 2, 200);
  await settle(page);
  await expect(vehicles.locator('input:checked')).toHaveCount(0);

  // Pressed by itself, and twice: its box gets a click of its own each time.
  const all = page.getByRole('checkbox', { name: 'Tüm araçlar' });
  const card = await placeOn(page, page.locator('label', { has: all }), 0.5);
  await press(page, card, 1);
  await expect(all).toBeChecked();
  await press(page, card, 1);
  await press(page, card, 2, 200);
  await expect(all).toBeChecked();
});

test('zooms the map twice', async ({ page }) => {
  recordRuns = false;
  await page.goto('/map');
  const zoomIn = page.getByRole('button', { name: 'Yakınlaştır', exact: true });
  const presses = await zoomIn.evaluateHandle((element) => {
    const seen = { count: 0 };
    element.addEventListener('click', () => (seen.count += 1));
    return seen;
  });
  const place = await placeOn(page, zoomIn, 0.5);

  await press(page, place, 1);
  await press(page, place, 2, 200);

  expect(await presses.evaluate(({ count }) => count)).toBe(2);
});
