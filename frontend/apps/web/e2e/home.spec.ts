import { expect, test, type Page } from '@playwright/test';
import { E2E_PASSWORD } from './fixtures/credentials';

const user = {
  id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
  email: 'tester@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};

function authResponse() {
  return {
    accessToken: 'access-user',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
    user,
  };
}

/** Mocks the minimal API surface the entry routes touch. */
async function installMockApi(page: Page, { hasSession }: { hasSession: boolean }) {
  await page.addInitScript(() => {
    localStorage.setItem('parkio.locale', 'en');
  });
  await page.route(/openstreetmap\.org|api\.maptiler\.com|fonts\.(googleapis|gstatic)\.com/, (route) =>
    route.abort(),
  );

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '');
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });

    if (method === 'POST' && path === '/auth/refresh-token') {
      if (hasSession) return json(authResponse());
      return json({ code: 'INVALID_TOKEN', message: 'No session', traceId: 'e2e-home' }, 401);
    }
    if (method === 'POST' && path === '/auth/login') return json(authResponse());
    if (method === 'GET' && path === '/notifications/me') return json([]);
    if (method === 'GET' && path === '/notifications/me/unread-count') return json({ count: 0 });
    if (method === 'GET' && path === '/users/me/vehicle') {
      return json({ vehicleType: 'SEDAN', plate: '35PK123' });
    }
    if (method === 'GET' && path === '/parking/spots/nearby') return json([]);
    if (method === 'GET' && path === '/geocoding/search') return json({ results: [] });

    return json({ code: 'NOT_MOCKED', message: `Unmocked ${method} ${path}` }, 500);
  });
}

test.describe('default route (/)', () => {
  test('sends unauthenticated visitors to public Explore instead of a login wall', async ({
    page,
  }) => {
    await installMockApi(page, { hasSession: false });
    await page.route('**/api/v1/public/explore/facilities**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          facilities: [],
          municipalTotalInScope: 0,
          municipalHiddenCount: 0,
          communitySpotCountInScope: null,
        }),
      }),
    );

    await page.goto('/');

    await expect(page).toHaveURL(/\/explore$/);
    await expect(page.getByTestId('public-explore-product')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Parkio public parking explore' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  });

  test('restores a returning session at / and lands on the map product home', async ({ page }) => {
    await installMockApi(page, { hasSession: true });

    await page.goto('/');

    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByLabel('Search location')).toBeVisible();
  });

  test('keeps login available and reaches the product home after sign-in', async ({ page }) => {
    await installMockApi(page, { hasSession: false });

    await page.goto('/login');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('link', { name: 'Explore without an account' })).toBeVisible();

    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Password').fill(E2E_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page).toHaveURL(/\/map$/);
  });

  test('keeps public legal pages reachable while /map stays protected', async ({ page }) => {
    await installMockApi(page, { hasSession: false });

    await page.goto('/terms');
    await expect(page.getByRole('heading', { name: 'Terms of Service' })).toBeVisible();

    await page.goto('/privacy');
    await expect(page.getByRole('heading', { name: 'Privacy Policy' })).toBeVisible();

    await page.goto('/map');
    await expect(page).toHaveURL(/\/login/);
  });
});

/** #811: a direct load of public Explore restores the session in place, without a redirect. */
test.describe('public Explore on a direct load', () => {
  async function mockEmptyDiscovery(page: Page) {
    await page.route('**/api/v1/public/explore/facilities**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          facilities: [],
          municipalTotalInScope: 0,
          municipalHiddenCount: 0,
          communitySpotCountInScope: null,
        }),
      }),
    );
  }

  test('offers a signed-in visitor the map, never Sign in, on load and on reload', async ({ page }) => {
    await installMockApi(page, { hasSession: true });
    await mockEmptyDiscovery(page);
    // Holds the restore, to see what the header offers while it runs.
    let releaseRestore = () => {};
    const restoreHeld = new Promise<void>((resolve) => {
      releaseRestore = resolve;
    });
    await page.route('**/api/v1/auth/refresh-token', async (route) => {
      await restoreHeld;
      await route.fallback();
    });

    await page.goto('/explore');
    const header = page.getByRole('banner');
    await expect(page.getByTestId('public-explore-product')).toBeVisible();
    await expect(header.getByRole('link', { name: 'Parkio home' })).toBeVisible();
    await expect(header.getByRole('link', { name: 'Sign in' })).toHaveCount(0);
    await expect(header.getByRole('link', { name: 'Go to map' })).toHaveCount(0);

    releaseRestore();
    await expect(header.getByRole('link', { name: 'Go to map' })).toBeVisible();
    await expect(header.getByRole('link', { name: 'Sign in' })).toHaveCount(0);
    await expect(page).toHaveURL(/\/explore$/);

    await page.reload();
    await expect(header.getByRole('link', { name: 'Go to map' })).toBeVisible();
    await expect(header.getByRole('link', { name: 'Sign in' })).toHaveCount(0);
    await expect(page).toHaveURL(/\/explore$/);
  });

  test('offers a signed-out visitor Sign in and stays on Explore', async ({ page }) => {
    await installMockApi(page, { hasSession: false });
    await mockEmptyDiscovery(page);

    await page.goto('/explore');

    const header = page.getByRole('banner');
    await expect(header.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(header.getByRole('link', { name: 'Go to map' })).toHaveCount(0);
    await expect(page).toHaveURL(/\/explore$/);
  });

  for (const [width, textSize] of [[360, 16], [320, 32], [768, 16]] as const) {
    test(`keeps the header and its help inside a window of ${width} px with text of ${textSize} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      // Chromium's setting "Font size", which moves the root font size and the rem of the media queries.
      const session = await page.context().newCDPSession(page);
      await session.send('Page.setFontSizes', { fontSizes: { standard: textSize, fixed: textSize } });
      await installMockApi(page, { hasSession: false });
      await mockEmptyDiscovery(page);
      await page.goto('/explore');

      const header = page.getByRole('banner');
      await expect(header.getByRole('link', { name: 'Sign in' })).toBeVisible();
      await header.locator('summary').click();
      await expect(header.getByRole('link', { name: 'info@parkio.dev' })).toBeVisible();
      const outside = await header.locator('a, summary, details p, details > div').evaluateAll((parts) =>
        parts
          .map((part) => ({ part, box: part.getBoundingClientRect() }))
          .filter(({ box }) => box.left < 0 || box.right > window.innerWidth)
          .map(({ part, box }) => `${part.tagName} "${part.textContent?.trim().slice(0, 30)}" ${box.left}..${box.right}`),
      );
      expect(outside).toEqual([]);
    });
  }
});
