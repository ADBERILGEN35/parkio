import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { E2E_PASSWORD } from './fixtures/credentials';

/**
 * CX-F04 / U04 browser acceptance: the name typed at registration goes with the registration
 * (D-D5), and the copy kept for a server that ignores it must only be applied to the account that
 * registered it. The mocked server here is such an older one: its profile keeps the default name.
 * Registration asks for no phone number. All backend traffic is mocked at the network layer with
 * synthetic accounts; nothing leaves the browser.
 */
const PASSWORD = E2E_PASSWORD;

const accountA = {
  id: '1a1a1a1a-0000-4000-8000-00000000000a',
  email: 'synthetic-a@parkio.test',
  status: 'ACTIVE',
  roles: ['USER'],
};
const accountB = {
  id: '2b2b2b2b-0000-4000-8000-00000000000b',
  email: 'synthetic-b@parkio.test',
  status: 'ACTIVE',
  roles: ['USER'],
};
type Account = typeof accountA;

interface ProfilePatch {
  body: Record<string, unknown>;
  authorization: string | undefined;
}

/** Access tokens rotate on every login/refresh: `access-<accountId>-<generation>`. */
function tokenFor(account: Account, generation = 1) {
  return `access-${account.id}-${generation}`;
}

function authResponse(account: Account, generation = 1) {
  return {
    accessToken: tokenFor(account, generation),
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
    user: account,
  };
}

/** Context-wide mock so every tab shares one synthetic cookie session. */
async function installMockApi(context: BrowserContext) {
  const state = {
    cookieSession: null as Account | null,
    patches: [] as ProfilePatch[],
    /** Bodies of `POST /auth/register`. */
    registrations: [] as Record<string, unknown>[],
    refreshes: [] as string[],
    /** Bearers the backend treats as expired (answered 401 everywhere). */
    expired: new Set<string>(),
    /** Awaited before answering a PATCH, to hold a controlled async boundary. */
    beforePatchResponse: null as null | ((patch: ProfilePatch) => Promise<void>),
  };
  let generation = 1;
  const byEmail = new Map([accountA, accountB].map((a) => [a.email, a]));
  const accountForBearer = (authorization: string | undefined) => {
    if (!authorization || state.expired.has(authorization)) return undefined;
    return [accountA, accountB].find((a) => authorization.startsWith(`Bearer access-${a.id}-`));
  };

  await context.addInitScript(() => {
    localStorage.setItem('parkio.locale', 'en');
  });
  await context.route(/openstreetmap\.org|api\.maptiler\.com|fonts\.(googleapis|gstatic)\.com/, (route) =>
    route.abort(),
  );
  await context.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '');
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    const bearerAccount = accountForBearer(request.headers().authorization);

    if (method === 'POST' && path === '/auth/refresh-token') {
      if (state.cookieSession) {
        state.refreshes.push(state.cookieSession.id);
        generation += 1;
        return json(authResponse(state.cookieSession, generation));
      }
      return json({ code: 'INVALID_TOKEN', message: 'No session', traceId: 'e2e-refresh' }, 401);
    }
    if (method === 'GET' && path === '/auth/registration-mode') return json({ mode: 'OPEN' });
    if (method === 'POST' && path === '/auth/register') {
      const body = request.postDataJSON() as { email?: string };
      state.registrations.push(body);
      const account = byEmail.get(body.email ?? '');
      if (!account) return json({ code: 'VALIDATION_FAILED', message: 'unknown' }, 400);
      return json(
        {
          accessToken: null,
          tokenType: 'Bearer',
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
          user: { ...account, status: 'PENDING_VERIFICATION' },
        },
        201,
      );
    }
    if (method === 'POST' && path === '/auth/login') {
      const body = request.postDataJSON() as { email?: string };
      const account = byEmail.get(body.email ?? '');
      if (!account) return json({ code: 'INVALID_CREDENTIALS', message: 'no' }, 401);
      state.cookieSession = account;
      generation += 1;
      return json(authResponse(account, generation));
    }
    if (method === 'POST' && path === '/auth/logout') {
      state.cookieSession = null;
      return json(null);
    }
    if (method === 'POST' && path === '/auth/verify-email') {
      return json({ ...accountA, status: 'ACTIVE' });
    }
    if (method === 'GET' && path === '/auth/me') {
      return bearerAccount ? json(bearerAccount) : json({ code: 'UNAUTHORIZED', message: 'no' }, 401);
    }
    // user-service's profile as it stands after registration: the neutral default name, no phone.
    // The preparing page reads it before applying the fields given at registration.
    if (method === 'GET' && path === '/users/me') {
      if (!bearerAccount) return json({ code: 'INVALID_TOKEN', message: 'expired', traceId: 'e2e-profile' }, 401);
      return json({
        id: `profile-${bearerAccount.id}`,
        authUserId: bearerAccount.id,
        email: bearerAccount.email,
        displayName: `Driver ${bearerAccount.id.slice(0, 4).toUpperCase()}`,
        phoneNumber: null,
        city: null,
        status: 'ACTIVE',
        createdAt: '2026-01-01T09:00:00Z',
      });
    }
    if (method === 'PATCH' && path === '/users/me') {
      const patch = {
        body: request.postDataJSON() as Record<string, unknown>,
        authorization: request.headers().authorization,
      };
      state.patches.push(patch);
      await state.beforePatchResponse?.(patch);
      if (!accountForBearer(patch.authorization)) {
        return json({ code: 'INVALID_TOKEN', message: 'expired', traceId: 'e2e-patch' }, 401);
      }
      return json(request.postDataJSON());
    }
    if (method === 'GET' && path === '/notifications/me') return json([]);
    if (method === 'GET' && path === '/notifications/me/unread-count') return json({ count: 0 });
    if (method === 'GET' && path === '/users/me/vehicle') return json({ vehicleType: 'SEDAN', plate: '35PK123' });
    if (method === 'GET' && path === '/parking/spots/nearby') return json([]);
    if (method === 'GET' && path === '/geocoding/search') return json({ results: [] });
    return json({ code: 'NOT_MOCKED', message: `Unmocked ${method} ${path}` }, 500);
  });
  return state;
}

async function register(page: Page, account: Account) {
  await page.goto('/register');
  await page.getByLabel('Display name').fill('Registrant A');
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByLabel(/I agree/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/check-email/);
}

/** In-app navigation: keeps the JS realm alive. */
async function spaGoto(page: Page, path: string) {
  await page.evaluate((nextPath) => {
    window.history.pushState({}, '', nextPath);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

async function login(page: Page, account: Account) {
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

function pendingStorage(page: Page) {
  return page.evaluate(() => localStorage.getItem('parkio.pendingProfile'));
}

/** Everything this page keeps in localStorage and sessionStorage, as one string. */
function browserStorageText(page: Page) {
  return page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
}

/** Bearer of a recorded request, as the account it authenticates. */
function bearerOwner(authorization: string | undefined) {
  if (authorization?.startsWith(`Bearer access-${accountA.id}-`)) return 'A';
  if (authorization?.startsWith(`Bearer access-${accountB.id}-`)) return 'B';
  return 'none';
}

test('A registers, B signs in in the same tab: no profile PATCH', async ({ context, page }) => {
  const api = await installMockApi(context);
  await register(page, accountA);
  await spaGoto(page, '/login');
  await login(page, accountB);

  await expect(page).toHaveURL(/\/map$/);
  await page.waitForTimeout(500);
  expect(api.patches).toEqual([]);
  expect(await pendingStorage(page)).toBeNull();
});

// D-D5 / C9: the profile starts with the name in whichever browser the account first signs in.
test('the registration carries the name, and the form asks for no phone number', async ({ context, page }) => {
  const api = await installMockApi(context);
  await page.goto('/register');
  await expect(page.getByLabel('Display name')).toBeVisible();
  await expect(page.locator('input[type="tel"]')).toHaveCount(0);
  await expect(page.getByLabel(/Phone/)).toHaveCount(0);

  await register(page, accountA);

  expect(api.registrations).toHaveLength(1);
  expect(api.registrations[0]).toMatchObject({ email: accountA.email, displayName: 'Registrant A' });
  expect(api.registrations[0]).not.toHaveProperty('phoneNumber');
});

test('A registers, A signs in: exactly one PATCH with A\'s name under A\'s bearer', async ({ context, page }) => {
  const api = await installMockApi(context);
  await register(page, accountA);
  await spaGoto(page, '/login');
  await login(page, accountA);

  await expect(page).toHaveURL(/\/map$/);
  await page.waitForTimeout(500);
  expect(api.patches).toEqual([
    {
      body: { displayName: 'Registrant A' },
      authorization: `Bearer ${tokenFor(accountA, 2)}`,
    },
  ]);
  expect(await pendingStorage(page)).toBeNull();
});

test('after a full reload, B does not get A\'s name; storage holds no phone number', async ({
  context,
  page,
}) => {
  const api = await installMockApi(context);
  await register(page, accountA);
  const stored = await pendingStorage(page);
  expect(await browserStorageText(page)).not.toContain('phoneNumber');
  expect(JSON.parse(stored!)).toEqual({
    ownerUserId: accountA.id,
    displayName: 'Registrant A',
    savedAt: expect.any(Number),
  });

  await page.goto('/login'); // full reload
  await login(page, accountB);

  await expect(page).toHaveURL(/\/map$/);
  await page.waitForTimeout(500);
  expect(api.patches).toEqual([]);
});

test('after a full reload, A gets the name once and is not asked for a phone number', async ({ context, page }) => {
  const api = await installMockApi(context);
  await register(page, accountA);
  await page.goto('/login');
  await login(page, accountA);

  await expect(page).toHaveURL(/\/map$/);
  await page.waitForTimeout(500);
  expect(api.patches.map((p) => p.body)).toEqual([{ displayName: 'Registrant A' }]);
  await expect(page.getByText(/phone number/i)).toHaveCount(0);
});

// #688: the verification email's link opens another tab, with its own sessionStorage and memory.
test('cross-tab: A opens the email link in another tab and signs in there: A\'s name is applied once', async ({
  context,
  page,
}) => {
  const api = await installMockApi(context);
  await register(page, accountA);

  const linkTab = await context.newPage();
  await linkTab.goto('/verify-email?token=synthetic-verify-token&lang=en');
  await linkTab.getByRole('button', { name: 'Sign in' }).click();
  await expect(linkTab).toHaveURL(/\/login$/);
  await login(linkTab, accountA);

  await expect(linkTab).toHaveURL(/\/map$/);
  await linkTab.waitForTimeout(500);
  expect(api.patches).toEqual([
    { body: { displayName: 'Registrant A' }, authorization: `Bearer ${tokenFor(accountA, 2)}` },
  ]);
  expect(await pendingStorage(linkTab)).toBeNull();
});

test('a legacy ownerless pending payload is never applied', async ({ context, page }) => {
  const api = await installMockApi(context);
  await page.goto('/login');
  await page.evaluate(() =>
    localStorage.setItem(
      'parkio.pendingProfile',
      JSON.stringify({ displayName: 'Legacy Name', needsPhoneReentry: true }),
    ),
  );
  await login(page, accountA);

  await expect(page).toHaveURL(/\/map$/);
  await page.waitForTimeout(500);
  expect(api.patches).toEqual([]);
  expect(await pendingStorage(page)).toBeNull();
});

test('multi-tab: another tab signs in as B, the registering tab reloads into B and applies nothing', async ({
  context,
  page,
}) => {
  const api = await installMockApi(context);
  await register(page, accountA);

  const other = await context.newPage();
  await other.goto('/login');
  await login(other, accountB);
  await expect(other).toHaveURL(/\/map$/);

  // Registering tab restores the shared cookie session (now B) on a protected route.
  await page.goto('/map');
  await expect(page).toHaveURL(/\/map$/);
  expect(api.patches).toEqual([]);
  // Protected bootstrap calls getPendingProfileFor(B) after refresh restores B;
  // that discards A's payload. Wait for that identity check, not a wall-clock
  // pause — 500ms was racing the refresh.
  await expect.poll(async () => pendingStorage(page)).toBeNull();
});

test('SDK retry: another tab signs in as B while A\'s PATCH awaits a 401; the retry never carries A\'s fields as B', async ({
  context,
  page,
}) => {
  const api = await installMockApi(context);
  await register(page, accountA);
  await spaGoto(page, '/login');

  let releasePatch!: () => void;
  const patchHeld = new Promise<void>((resolve) => {
    releasePatch = resolve;
  });
  let firstPatchSeen!: () => void;
  const firstPatch = new Promise<void>((resolve) => {
    firstPatchSeen = resolve;
  });
  api.beforePatchResponse = async (patch) => {
    if (api.patches.length === 1) {
      // A's access token has expired server-side: this attempt is answered 401.
      api.expired.add(patch.authorization ?? '');
      firstPatchSeen();
      await patchHeld;
    }
  };

  // A real second tab, open on the sign-in page before anyone signs in: once A is signed in, a new
  // load of that page would send its visitor on as A (D-D6).
  const other = await context.newPage();
  await other.goto('/login');
  await expect(other.getByRole('button', { name: 'Sign in' })).toBeVisible();

  await login(page, accountA);
  await firstPatch;
  // The second tab signs in as B, replacing the shared refresh cookie.
  await login(other, accountB);
  await expect(other).toHaveURL(/\/map$/);
  releasePatch();

  await expect.poll(() => api.refreshes.length).toBe(1);
  await page.waitForTimeout(500);
  expect(api.refreshes).toEqual([accountB.id]);
  expect(api.patches.map((p) => bearerOwner(p.authorization))).toEqual(['A']);
  expect(api.patches[0].body).toEqual({ displayName: 'Registrant A' });
});

test('SDK retry: same-account refresh retries A\'s PATCH once under A\'s rotated token', async ({ context, page }) => {
  const api = await installMockApi(context);
  await register(page, accountA);
  await spaGoto(page, '/login');
  api.beforePatchResponse = async (patch) => {
    if (api.patches.length === 1) api.expired.add(patch.authorization ?? '');
  };

  await login(page, accountA);

  await expect(page).toHaveURL(/\/map$/);
  await page.waitForTimeout(500);
  expect(api.refreshes).toEqual([accountA.id]);
  expect(api.patches).toEqual([
    {
      body: { displayName: 'Registrant A' },
      authorization: `Bearer ${tokenFor(accountA, 2)}`,
    },
    {
      body: { displayName: 'Registrant A' },
      authorization: `Bearer ${tokenFor(accountA, 3)}`,
    },
  ]);
});
