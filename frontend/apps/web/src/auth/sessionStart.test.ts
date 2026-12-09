import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiErrorBody, server } from '@/test/server';
import type { AuthSession } from './session';

const BASE = 'http://localhost/api/v1';
const CSRF_TOKEN = 'csrf-test-value';
const user = {
  id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
  email: 'tester@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};

/** What auth-service does with the browser's cookies, and every request it was sent. */
const authServer = {
  hasSession: false,
  csrfFailures: 0,
  requests: [] as string[],
  answer(request: string, body: unknown, status = 200) {
    this.requests.push(`${request} ${status}`);
    return HttpResponse.json(body as Record<string, unknown>, { status });
  },
  session() {
    return {
      accessToken: 'access-test-value',
      tokenType: 'Bearer',
      accessTokenExpiresAt: '2999-01-01T00:00:00Z',
      refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
      csrfToken: CSRF_TOKEN,
      user,
    };
  },
};

let page: { readonly authSession: AuthSession; dispose(): void } | null = null;

/** Grants the lock at once: one tab, as in a browser with Web Locks. */
function installLocks() {
  const request = async (_name: string, optionsOrRun: unknown, run?: (lock: object) => unknown) =>
    (typeof optionsOrRun === 'function' ? optionsOrRun : run)?.({ name: _name });
  Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
}

/**
 * A page load: everything in memory starts again, the CSRF token the client holds included, and
 * the browser's storage and cookies stay. The session is wired to the SDK as the app runtime wires
 * it, without the router and its pages.
 */
async function loadPage(entry: 'protected' | 'public-restore' = 'protected') {
  page?.dispose();
  vi.resetModules();
  const { setRefreshHandler } = await import('@parkio/api-client');
  const { createParkioSdk } = await import('@/app/sdk');
  const { createAuthStore } = await import('./auth-store');
  const { createAuthSession } = await import('./session');
  const { MemoryOnlyTokenStorage } = await import('@/platform/browser/token-storage');
  const tokenStorage = new MemoryOnlyTokenStorage();
  const authStore = createAuthStore();
  const unsubscribe = authStore.subscribe((state) => {
    if (state.accessToken) {
      tokenStorage.setTokens({ accessToken: state.accessToken });
    } else {
      tokenStorage.clearTokens();
    }
  });
  const sdk = createParkioSdk({
    baseURL: BASE,
    tokenStorage,
    onAuthFailure: () => authSession.handleSdkUnauthorized(),
    onAccountNotActive: () => authSession.handleAccountNotActive(),
    sessionGeneration: () => authSession.sessionGeneration(),
  });
  const authSession = createAuthSession({ authApi: sdk.authApi, authStore });
  setRefreshHandler(authSession.refreshThroughSdk);
  page = {
    authSession,
    dispose() {
      unsubscribe();
      authSession.dispose();
      setRefreshHandler(null);
    },
  };
  authServer.requests = [];
  const lifecycle = await authSession.bootstrap(entry);
  return { lifecycle, requests: authServer.requests, authSession, authApi: sdk.authApi };
}

beforeEach(() => {
  installLocks();
  authServer.hasSession = false;
  authServer.csrfFailures = 0;
  server.use(
    http.get(`${BASE}/auth/csrf`, () => {
      if (authServer.csrfFailures > 0) {
        authServer.csrfFailures -= 1;
        return authServer.answer('GET /auth/csrf', apiErrorBody('SERVICE_UNAVAILABLE', 'down'), 503);
      }
      return authServer.answer('GET /auth/csrf', { token: CSRF_TOKEN });
    }),
    http.post(`${BASE}/auth/refresh-token`, ({ request }) => {
      if (!authServer.hasSession) {
        return authServer.answer('POST /auth/refresh-token', apiErrorBody('INVALID_TOKEN', 'No session'), 401);
      }
      if (request.headers.get('X-XSRF-TOKEN') !== CSRF_TOKEN) {
        return authServer.answer(
          'POST /auth/refresh-token',
          apiErrorBody('CSRF_TOKEN_REQUIRED', 'CSRF token required'),
          403,
        );
      }
      return authServer.answer('POST /auth/refresh-token', authServer.session());
    }),
    http.post(`${BASE}/auth/login`, () => {
      authServer.hasSession = true;
      return authServer.answer('POST /auth/login', authServer.session());
    }),
    http.post(`${BASE}/auth/logout`, ({ request }) => {
      if (request.headers.get('X-XSRF-TOKEN') !== CSRF_TOKEN) {
        return authServer.answer('POST /auth/logout', apiErrorBody('CSRF_TOKEN_REQUIRED', 'CSRF token required'), 403);
      }
      authServer.hasSession = false;
      return authServer.answer('POST /auth/logout', null);
    }),
  );
});

afterEach(() => {
  page?.dispose();
  page = null;
  delete (navigator as { locks?: LockManager }).locks;
  vi.restoreAllMocks();
});

describe('the requests a page load spends on the session', () => {
  it('fetches the CSRF token first when the browser holds a session, so no refresh is refused', async () => {
    authServer.hasSession = true;
    // The first load in this browser cannot know: it asks as before, and is refused once.
    const first = await loadPage();
    expect(first.lifecycle).toBe('authenticated');

    const reload = await loadPage();

    expect(reload.lifecycle).toBe('authenticated');
    expect(reload.requests).toEqual(['GET /auth/csrf 200', 'POST /auth/refresh-token 200']);
  });

  it('restores the session all the same when the CSRF token cannot be fetched first', async () => {
    authServer.hasSession = true;
    await loadPage();
    authServer.csrfFailures = 1;

    const reload = await loadPage();

    expect(reload.lifecycle).toBe('authenticated');
    expect(reload.requests).toEqual([
      'GET /auth/csrf 503',
      'POST /auth/refresh-token 403',
      'GET /auth/csrf 200',
      'POST /auth/refresh-token 200',
    ]);
  });

  it.each(['protected', 'public-restore'] as const)(
    'sends no refresh on a %s entry once the server has said the browser holds no session',
    async (entry) => {
      const first = await loadPage(entry);
      expect(first.requests).toEqual(['POST /auth/refresh-token 401']);

      const reload = await loadPage(entry);

      expect(reload.lifecycle).toBe('anonymous');
      expect(reload.requests).toEqual([]);
    },
  );

  it('sends no refresh after a sign-out the server confirmed', async () => {
    authServer.hasSession = true;
    const signedIn = await loadPage();
    await expect(signedIn.authSession.logout()).resolves.toEqual({ backendSucceeded: true });

    const reload = await loadPage();

    expect(reload.lifecycle).toBe('anonymous');
    expect(reload.requests).toEqual([]);
  });

  it('restores a session that a sign-in started after the browser held none', async () => {
    const signedOut = await loadPage();
    await signedOut.authSession.signIn(() =>
      signedOut.authApi.login({ email: user.email, password: 'test-password-value' }),
    );

    const reload = await loadPage();

    expect(reload.lifecycle).toBe('authenticated');
    expect(reload.requests).toEqual(['GET /auth/csrf 200', 'POST /auth/refresh-token 200']);
  });

  it('keeps retrying the revoke of a sign-out the server has not confirmed', async () => {
    authServer.hasSession = true;
    const signedIn = await loadPage();
    server.use(http.post(`${BASE}/auth/logout`, () => HttpResponse.error()));
    await expect(signedIn.authSession.logout()).resolves.toEqual({ backendSucceeded: false });
    server.resetHandlers();
    server.use(
      http.post(`${BASE}/auth/logout`, () => {
        authServer.hasSession = false;
        return authServer.answer('POST /auth/logout', null);
      }),
    );

    const reload = await loadPage();

    expect(reload.lifecycle).toBe('anonymous');
    expect(reload.requests).toEqual(['POST /auth/logout 200']);
    expect(authServer.hasSession).toBe(false);
  });
});
