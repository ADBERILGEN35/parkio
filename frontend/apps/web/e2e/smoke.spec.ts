import { expect, test, type Page, type Route } from '@playwright/test';
import { E2E_NEW_PASSWORD, E2E_PASSWORD } from './fixtures/credentials';
import { testPhotoFile } from './fixtures/photo';

const SPOT_ID = '0b8f6c3a-0000-0000-0000-000000000123';
const MEDIA_ID = '0b8f6c3a-0000-0000-0000-0000000000a1';
const USER_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';
const CASE_ID = '0b8f6c3a-0000-0000-0000-0000000000c1';
const PASSWORD = E2E_PASSWORD;
const NEW_PASSWORD = E2E_NEW_PASSWORD;

const user = { id: USER_ID, email: 'tester@parkio.dev', status: 'ACTIVE', roles: ['USER'] };
const moderator = { ...user, email: 'mod@parkio.dev', roles: ['MODERATOR'] };

function authResponse(authUser = user) {
  return {
    accessToken: `access-${authUser.roles[0].toLowerCase()}`,
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
    user: authUser,
  };
}

const registeredResponse = {
  accessToken: null,
  tokenType: 'Bearer',
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
  user: { ...user, status: 'PENDING_VERIFICATION' },
};

const publicSpot = {
  id: SPOT_ID,
  mediaId: MEDIA_ID,
  latitude: 41.01,
  longitude: 28.97,
  addressText: '12 Curb Lane',
  description: 'Shaded street spot',
  manualLocationEdited: true,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  expiresAt: '2999-01-01T00:00:00Z',
  createdAt: '2026-06-13T10:00:00Z',
  updatedAt: '2026-06-13T10:00:00Z',
};

const createdSpot = {
  ...publicSpot,
  ownerUserId: USER_ID,
  confidenceScore: 50,
  verificationCount: 0,
  filledReportCount: 0,
};

const openCase = {
  id: CASE_ID,
  targetType: 'PARKING_SPOT',
  targetId: SPOT_ID,
  reason: 'FAKE_PHOTO',
  severity: 'HIGH',
  status: 'OPEN',
  assignedModeratorId: null,
  reportCount: 3,
  resolutionAction: null,
  resolutionNote: null,
  openedAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
  resolvedAt: null,
};


// A claim atomically starts a COMMUNITY parking session; the app then reads it back from
// GET /parking/sessions/active before it confirms the claim.
const claimedSession = {
  id: '33333333-3333-4333-8333-333333333333',
  status: 'ACTIVE',
  parkingSource: 'COMMUNITY',
  startedAt: '2026-07-24T11:00:00.000Z',
  endedAt: null,
  latitude: 41.01,
  longitude: 28.97,
  estimatedFee: null,
  lastConfirmedAt: '2026-07-24T11:00:00.000Z',
  completionType: null,
};

async function installMockApi(page: Page) {
  let currentUser: typeof user | typeof moderator | null = null;
  let claimed = false;

  await page.addInitScript(() => {
    localStorage.setItem('parkio.locale', 'en');
  });
  await page.route(/openstreetmap\.org|api\.maptiler\.com|fonts\.(googleapis|gstatic)\.com/, (route) =>
    route.abort(),
  );

  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '');
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });

    if (method === 'POST' && path === '/auth/refresh-token') {
      if (currentUser) return json(authResponse(currentUser));
      return json({ code: 'INVALID_TOKEN', message: 'No session', traceId: 'e2e-refresh' }, 401);
    }
    if (method === 'GET' && path === '/auth/registration-mode') return json({ mode: 'OPEN' });
    if (method === 'POST' && path === '/auth/register') return json(registeredResponse, 201);
    if (method === 'POST' && path === '/auth/verify-email') return json(user);
    if (method === 'POST' && path === '/auth/resend-verification') return json(null);
    if (method === 'POST' && path === '/auth/forgot-password') return json(null);
    if (method === 'POST' && path === '/auth/reset-password') return json(null);
    if (method === 'POST' && path === '/auth/login') {
      const body = request.postDataJSON() as { email?: string };
      currentUser = body.email === moderator.email ? moderator : user;
      return json(authResponse(currentUser));
    }
    // user-service's profile as it stands after registration: the neutral default name, no phone.
    // The preparing page reads it before applying the name given at registration.
    if (method === 'GET' && path === '/users/me') {
      const owner = currentUser ?? user;
      return json({
        id: '0b8f6c3a-0000-0000-0000-0000000000b1',
        authUserId: owner.id,
        email: owner.email,
        displayName: 'Driver 6F96',
        phoneNumber: null,
        city: null,
        status: 'ACTIVE',
        createdAt: '2026-01-01T09:00:00Z',
      });
    }
    if (method === 'PATCH' && path === '/users/me') {
      return json(request.postDataJSON());
    }
    if (method === 'POST' && path === '/auth/logout') {
      currentUser = null;
      return json(null);
    }
    if (method === 'GET' && path === '/auth/me') return json(currentUser ?? user);
    if (method === 'GET' && path === '/notifications/me') return json([]);
    if (method === 'GET' && path === '/notifications/me/unread-count') return json({ count: 0 });
    if (method === 'GET' && path === '/users/me/vehicle') {
      return json({ vehicleType: 'SEDAN', plate: '35PK123' });
    }
    if (method === 'GET' && path === '/parking/spots/nearby') return json([publicSpot]);
    // Forward geocoding is now proxied through the gateway (ADR-014); the browser no
    // longer calls Nominatim. These flows drive the map via manual coordinates, so an
    // empty result set is sufficient to keep the typeahead a no-op.
    if (method === 'GET' && path === '/geocoding/search') return json({ results: [] });
    if (method === 'POST' && path === '/media/upload') {
      return json({ mediaId: MEDIA_ID, status: 'STORED' });
    }
    if (method === 'POST' && path === '/parking/spots') return json(createdSpot, 201);
    if (method === 'GET' && path === `/parking/spots/${SPOT_ID}`) return json(publicSpot);
    // The case detail asks whether the moderator submitted the spot (#808): not theirs.
    if (method === 'GET' && path === `/parking/my-spots/${SPOT_ID}`) {
      return json({ code: 'SPOT_NOT_FOUND', message: 'Spot not found.' }, 404);
    }
    if (method === 'GET' && path === '/parking/sessions/active') {
      return claimed ? json(claimedSession) : route.fulfill({ status: 204 });
    }
    if (method === 'POST' && path === `/parking/spots/${SPOT_ID}/claim`) {
      claimed = true;
      return json({ ...publicSpot, status: 'FILLED' });
    }
    if (method === 'POST' && path === `/parking/spots/${SPOT_ID}/verify`) return json(publicSpot);
    if (method === 'POST' && path === '/moderation/reports') {
      return json({
        id: '0b8f6c3a-0000-0000-0000-0000000000r1',
        targetType: 'PARKING_SPOT',
        targetId: SPOT_ID,
        reason: 'FAKE_PHOTO',
        description: null,
        reporterUserId: USER_ID,
        caseId: CASE_ID,
        createdAt: '2026-06-13T10:00:00Z',
      }, 201);
    }
    if (method === 'GET' && path === `/parking/spots/${SPOT_ID}/media-access-url`) {
      return json({
        spotId: SPOT_ID,
        mediaId: MEDIA_ID,
        accessUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        expiresAt: '2999-01-01T00:00:00Z',
      });
    }
    if (method === 'GET' && path === '/moderation/cases') return json([openCase]);
    if (method === 'GET' && path === `/moderation/cases/${CASE_ID}`) return json(openCase);
    if (method === 'POST' && path === `/moderation/cases/${CASE_ID}/assign`) {
      return json({ ...openCase, assignedModeratorId: USER_ID, status: 'IN_REVIEW' });
    }
    if (method === 'POST' && path === `/moderation/cases/${CASE_ID}/resolve`) {
      return json({ ...openCase, status: 'RESOLVED', resolutionAction: 'APPROVE' });
    }
    if (method === 'GET' && path === '/moderation/appeals') return json([]);
    if (method === 'GET' && path === '/parking/review-queue') return json([]);

    return json({ code: 'NOT_MOCKED', message: `Unmocked ${method} ${path}` }, 500);
  });
}

async function login(page: Page, email = user.email) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/map$/);
}

async function spaGoto(page: Page, path: string) {
  await page.evaluate((nextPath) => {
    window.history.pushState({}, '', nextPath);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await expect(page).toHaveURL(new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
}

async function fillCreateSpotWizard(page: Page) {
  await spaGoto(page, '/upload');
  await page.getByLabel('Spot photo', { exact: true }).setInputFiles(testPhotoFile('spot'));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('Advanced coordinates').click();
  await page.getByLabel('Latitude').fill('41.01');
  await page.getByLabel('Longitude').fill('28.97');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('Sedan', { exact: true }).click();
  await page.getByLabel('Parking context').selectOption('STREET_PARKING');
  await page.getByText('Looks legal', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
}

test.beforeEach(async ({ page }) => {
  await installMockApi(page);
});

test('auth: register, verify email, then login', async ({ page }) => {
  await page.goto('/register');
  await page.getByLabel('Full name').fill('E2E Tester');
  await page.getByLabel('Email').fill('tester@parkio.dev');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByLabel(/I agree/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/check-email/);

  await page.goto('/verify-email?token=test-token');
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Email').fill('tester@parkio.dev');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/map$/);
});

test('auth: forgot password, reset password, then login', async ({ page }) => {
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill('tester@parkio.dev');
  await page.getByRole('button', { name: 'Send instructions' }).click();
  await expect(
    page.getByRole('main').getByText(/we sent password reset instructions/i),
  ).toBeVisible();

  await page.goto('/reset-password?token=reset-token');
  await page.getByLabel('New password').fill(NEW_PASSWORD);
  await page.getByLabel('Confirm password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Reset password' }).click();
  await expect(page).toHaveURL(/\/login/);

  await page.getByLabel('Email').fill('tester@parkio.dev');
  await page.getByLabel('Password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/map$/);
});

test('parking: upload image and create spot', async ({ page }) => {
  await login(page);
  await fillCreateSpotWizard(page);
  await page.getByRole('button', { name: 'Upload & create spot' }).click();

  await expect(page.getByRole('heading', { name: 'Spot created' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/spots/${SPOT_ID}$`));
});

for (const viewport of [
  { width: 1366, height: 768 },
  { width: 360, height: 740 },
]) {
  test(`parking: after a refused upload only the page's content scrolls at ${viewport.width}x${viewport.height} (LK-1)`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.route('**/api/v1/media/upload', (route) =>
      route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'RATE_LIMITED', message: 'Too many uploads.', traceId: 'e2e-refused-upload' }),
      }),
    );
    await login(page);
    await fillCreateSpotWizard(page);
    const share = page.getByRole('button', { name: 'Upload & create spot' });
    await share.click();
    await expect(page.getByRole('main').getByRole('alert').first()).toBeVisible();
    await expect(share).toBeEnabled();

    // The shell fills the window: the header and the tab bar stay, and nothing lies below them.
    await page.mouse.move(viewport.width / 2, viewport.height / 2);
    await page.mouse.wheel(0, 5_000);
    await page.evaluate(() => window.scrollTo(0, 5_000));
    const shell = await page.evaluate(() => ({
      below: document.documentElement.scrollHeight - document.documentElement.clientHeight,
      scrolled: window.scrollY,
    }));
    expect(shell).toEqual({ below: 0, scrolled: 0 });
    await share.scrollIntoViewIfNeeded();
    await expect(share).toBeInViewport({ ratio: 1 });
  });
}

test('parking: a pasted link in the description keeps the review step within the screen', async ({ page }) => {
  await login(page);
  await spaGoto(page, '/upload');
  await page.getByLabel('Spot photo', { exact: true }).setInputFiles(testPhotoFile('spot'));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('Advanced coordinates').click();
  await page.getByLabel('Latitude').fill('41.01');
  await page.getByLabel('Longitude').fill('28.97');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page
    .getByLabel('Description (optional)')
    .fill(`See https://maps.example.test/place/${'Kemeralti-Konak-'.repeat(6)}@38.4189452,27.1287345,17z`);
  await page.getByText('Sedan', { exact: true }).click();
  await page.getByLabel('Parking context').selectOption('STREET_PARKING');
  await page.getByText('Looks legal', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();

  const share = page.getByRole('button', { name: 'Upload & create spot' });
  await expect(share).toBeVisible();
  const width = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(width.scroll).toBeLessThanOrEqual(width.client + 1);
  const box = await share.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(width.client + 1);
});

test('parking: a file that is not a readable image is refused on the photo step', async ({ page }) => {
  const uploads: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/media/upload')) uploads.push(request.url());
  });
  await login(page);
  await spaGoto(page, '/upload');
  // Named and typed as a JPEG, but the content is plain text.
  await page.getByLabel('Spot photo', { exact: true }).setInputFiles({
    name: 'not-a-photo.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('this is not an image', 'utf8'),
  });

  await expect(
    page.getByText('This photo could not be read. Choose another JPEG or PNG photo.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: '1. Photo' })).toBeVisible();
  await expect(page.getByText('Advanced coordinates')).toHaveCount(0);
  expect(uploads).toEqual([]);
});

test('map: search overlay and results sheet stay usable', async ({ page }) => {
  await login(page);
  const mobile = (page.viewportSize()?.width ?? 1024) < 768;

  await expect(page.getByLabel('Search location')).toBeVisible();
  if (mobile) {
    await expect(page.getByRole('button', { name: 'Filters and search options' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Search results, collapsed/ })).toBeVisible();
    await page.getByRole('button', { name: 'Filters and search options' }).click();
  } else {
    await expect(page.getByRole('heading', { name: 'Find parking' })).toBeVisible();
    await page.getByText('Advanced coordinates').click();
  }
  await page.getByLabel('Latitude').fill('41.01');
  await page.getByLabel('Longitude').fill('28.97');
  await page.getByRole('button', { name: 'Search nearby' }).click();

  await expect(page.getByRole('region', { name: 'Search results' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^1 spots?$/ })).toBeVisible();
  if (mobile) {
    await expect(page.getByRole('button', { name: /Search results, half/ })).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: '1 spot', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '12 Curb Lane' })).toHaveAttribute(
    'href',
    `/spots/${SPOT_ID}`,
  );
  await page.getByRole('link', { name: 'View details' }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('link', { name: 'View details' })).toBeVisible();
  await expect(page.getByText('Fits your Sedan')).toBeVisible();

  if (mobile) {
    const handle = page.getByRole('button', { name: /Search results, half/ });
    const box = await handle.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 90, { steps: 8 });
      await page.mouse.up();
    }
    await expect(page.getByRole('button', { name: /Search results, collapsed/ })).toBeVisible();
    await page.getByRole('button', { name: /Search results, collapsed/ }).press('ArrowUp');
    await expect(page.getByRole('button', { name: /Search results, half/ })).toBeVisible();

    const layout = await page.evaluate(() => {
      const sheet = document.querySelector('[aria-label="Search results"]');
      // The desktop header and the phone bar share the name; only the one for this width is displayed.
      const nav = [...document.querySelectorAll('nav[aria-label="Primary"]')].find(
        (candidate) => candidate.getClientRects().length > 0,
      );
      const handle = sheet?.querySelector('button[aria-label^="Search results"]');
      if (!sheet || !handle || !nav) return null;
      const handleRect = handle.getBoundingClientRect();
      const navRect = nav.getBoundingClientRect();
      return {
        handleBottom: handleRect.bottom,
        navTop: navRect.top,
      };
    });
    expect(layout).not.toBeNull();
    expect(layout?.handleBottom).toBeLessThanOrEqual((layout?.navTop ?? 0) + 1);
  }

  await page.getByRole('button', { name: 'Community parking spot near 12 Curb Lane, Active' }).click();
  await expect(page.getByTestId('selected-spot-preview')).toBeVisible();
  await expect(page.getByRole('link', { name: 'View spot details' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  if (mobile) {
    // Phase A1 guarantee: selecting a spot drops the sheet to its peek, and the
    // preview is anchored *above* that peek — so the preview must never cover the
    // drag handle (its bottom edge sits at or above the handle's top edge). Poll so
    // the measurement lands after the sheet's snap transition settles, not mid-flight.
    await expect(page.getByRole('button', { name: /Search results, collapsed/ })).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const preview = document.querySelector('[data-testid="selected-spot-preview"]');
          const handle = document.querySelector(
            '[aria-label="Search results"] button[aria-label^="Search results"]',
          );
          if (!preview || !handle) return Number.POSITIVE_INFINITY;
          return preview.getBoundingClientRect().bottom - handle.getBoundingClientRect().top;
        }),
      )
      .toBeLessThanOrEqual(1);
  }
});

test('parking: open spot details and claim spot', async ({ page }) => {
  await login(page);
  await spaGoto(page, `/spots/${SPOT_ID}`);

  await expect(page.getByRole('heading', { name: '12 Curb Lane' })).toBeVisible();
  // Parking here saves the user's location and marks the spot filled for everyone, so it asks
  // for an explicit confirmation before the request fires.
  await page.getByRole('button', { name: 'I parked here', exact: true }).click();
  await expect(
    page.getByText('This saves your parked location and marks the spot filled for everyone. Continue?'),
  ).toBeVisible();

  // The claim starts a parking session; the app reads it back before it confirms.
  const calls: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/v1/')) calls.push(`${request.method()} ${pathname.slice('/api/v1'.length)}`);
  });
  await page.getByRole('button', { name: 'Yes, I parked here' }).click();
  await expect(
    page.getByRole('main').getByText('Parked — your session is active and the spot is marked filled.'),
  ).toBeVisible();
  const claim = calls.indexOf(`POST /parking/spots/${SPOT_ID}/claim`);
  expect(claim, calls.join(', ')).toBeGreaterThanOrEqual(0);
  expect(calls.slice(claim + 1), calls.join(', ')).toContain('GET /parking/sessions/active');
});

test('parking: report and verify spot flows', async ({ page }) => {
  await login(page);
  await spaGoto(page, `/spots/${SPOT_ID}`);

  await page.getByLabel('Verify — what did you observe?').selectOption('AVAILABLE');
  await page.getByRole('button', { name: 'Submit verification' }).click();
  await expect(page.getByRole('main').getByText(/Thanks/)).toBeVisible();

  await page.getByLabel('What is wrong with this spot?').selectOption('FAKE_PHOTO');
  await page.getByRole('button', { name: 'Report this spot' }).click();
  await expect(page.getByRole('main').getByText(/Report submitted/)).toBeVisible();
});

test('moderation: moderator opens queue and resolves case', async ({ page }) => {
  await login(page, moderator.email);
  await spaGoto(page, '/moderation');

  await page.getByRole('button', { name: /Fake photo/ }).click();
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await expect(page.getByText(/Case assigned/)).toBeVisible();
  await page.getByLabel('Resolve with action').selectOption('APPROVE');
  await page.getByRole('button', { name: 'Resolve case' }).click();
  await expect(page.getByRole('main').getByText(/Case resolved/)).toBeVisible();
});
