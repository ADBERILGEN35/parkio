import {
  NetworkError,
  RateLimitError,
  refreshSession,
  ServerError,
  UnauthorizedError,
} from '@parkio/api-client';
import type { AuthResponse, User } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWebAppRuntime, type WebAppRuntime } from '@/app/runtime';
import { createMemoryAppRouter } from '@/routing/create-app-router';
import { API_BASE, apiErrorBody, server } from '@/test/server';

const REFRESH_URL = `${API_BASE}/auth/refresh-token`;
const ME_URL = `${API_BASE}/auth/me`;
let runtime: WebAppRuntime;

const primaryUser: User = {
  id: 'u1',
  email: 'tester@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};
const replacementUser: User = {
  id: 'u2',
  email: 'replacement@parkio.dev',
  status: 'ACTIVE',
  roles: ['ADMIN'],
};

function authResponse(accessToken: string, user = primaryUser): AuthResponse {
  return {
    accessToken,
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2026-06-22T12:00:00Z',
    refreshTokenExpiresAt: '2026-07-22T12:00:00Z',
    user,
  };
}

beforeEach(() => {
  runtime = createWebAppRuntime({
    baseURL: API_BASE,
    createRouter: () => createMemoryAppRouter({ initialEntries: ['/'] }),
  });
});

afterEach(() => {
  runtime.dispose();
  localStorage.clear();
});

describe('refresh handler (real coordinator + store)', () => {
  it('restores the session and keeps the access token memory-only', async () => {
    server.use(http.post(REFRESH_URL, () => HttpResponse.json(authResponse('mem-token'))));

    const token = await refreshSession();

    expect(token).toBe('mem-token');
    expect(runtime.authStore.getState().accessToken).toBe('mem-token');
    expect(runtime.authStore.getState().isAuthenticated).toBe(true);
    expect(runtime.authStore.getState().identity).toMatchObject({
      state: 'authenticated',
      userId: 'u1',
    });
    // Never persisted: refresh token stays in the HttpOnly cookie, access token in memory.
    expect(localStorage.getItem('parkio.accessToken')).toBeNull();
    expect(localStorage.getItem('parkio.refreshToken')).toBeNull();
  });

  it('clears the session on refresh failure, hitting the network once for concurrent callers', async () => {
    runtime.authStore.getState().setSession('stale', authResponse('stale').user);
    let calls = 0;
    server.use(
      http.post(REFRESH_URL, () => {
        calls += 1;
        return HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'expired'), { status: 401 });
      }),
    );

    const [a, b] = await Promise.all([refreshSession(), refreshSession()]);

    expect(a).toBeNull();
    expect(b).toBeNull();
    expect(calls).toBe(1); // single-flight: one network refresh for both callers
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);
    expect(runtime.authStore.getState().accessToken).toBeNull();
  });

  it('does not resurrect a session that was logged out during an in-flight refresh', async () => {
    // Created synchronously so the resolvers are real before the request fires.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markStarted: () => void = () => {};
    const handlerStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    server.use(
      http.post(REFRESH_URL, async () => {
        markStarted();
        await gate;
        return HttpResponse.json(authResponse('late-token'));
      }),
    );

    const pending = refreshSession();
    await handlerStarted; // the refresh request is now genuinely in flight
    // User logs out while the refresh request is still in flight.
    runtime.authStore.getState().clearSession();
    release();
    const token = await pending;

    expect(token).toBeNull();
    expect(runtime.authStore.getState().isAuthenticated).toBe(false);
    expect(runtime.authStore.getState().accessToken).toBeNull();
  });

  it('integrates concurrent unauthorized requests with one SDK-coordinated refresh', async () => {
    runtime.authStore.getState().setSession('stale-token', authResponse('stale-token').user);
    let refreshCalls = 0;
    server.use(
      http.get(ME_URL, ({ request }) => {
        if (request.headers.get('authorization') !== 'Bearer fresh-token') {
          return HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'expired'), { status: 401 });
        }
        return HttpResponse.json(authResponse('fresh-token').user);
      }),
      http.post(REFRESH_URL, () => {
        refreshCalls += 1;
        return HttpResponse.json(authResponse('fresh-token'));
      }),
    );

    const [first, second] = await Promise.all([
      runtime.sdk.authApi.me(),
      runtime.sdk.authApi.me(),
    ]);

    expect(first.id).toBe('u1');
    expect(second.id).toBe('u1');
    expect(refreshCalls).toBe(1);
    expect(runtime.authStore.getState().accessToken).toBe('fresh-token');
  });

  it('does not let a stale SDK refresh success clear or overwrite a replacement identity', async () => {
    runtime.authStore.getState().setSession('identity-a-token', primaryUser);
    let releaseRefresh: () => void = () => {};
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let markRefreshStarted: () => void = () => {};
    const refreshStarted = new Promise<void>((resolve) => {
      markRefreshStarted = resolve;
    });
    server.use(
      http.get(ME_URL, () =>
        HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'expired'), { status: 401 }),
      ),
      http.post(REFRESH_URL, async () => {
        markRefreshStarted();
        await refreshGate;
        return HttpResponse.json(authResponse('late-identity-a-token'));
      }),
    );

    const request = runtime.sdk.authApi.me();
    await refreshStarted;
    runtime.authStore
      .getState()
      .setSession('identity-b-token', replacementUser);
    const replacementEpoch = runtime.authStore.getState().sessionEpoch;
    releaseRefresh();

    await expect(request).rejects.toBeInstanceOf(UnauthorizedError);
    expect(runtime.authStore.getState().accessToken).toBe('identity-b-token');
    expect(runtime.authStore.getState().identity.userId).toBe(replacementUser.id);
    expect(runtime.authStore.getState().sessionEpoch).toBe(replacementEpoch);
  });

  it('does not let a stale SDK refresh failure tear down a replacement identity', async () => {
    runtime.authStore.getState().setSession('identity-a-token', primaryUser);
    let releaseRefresh: () => void = () => {};
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let markRefreshStarted: () => void = () => {};
    const refreshStarted = new Promise<void>((resolve) => {
      markRefreshStarted = resolve;
    });
    server.use(
      http.get(ME_URL, () =>
        HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'expired'), { status: 401 }),
      ),
      http.post(REFRESH_URL, async () => {
        markRefreshStarted();
        await refreshGate;
        return HttpResponse.json(
          apiErrorBody('INVALID_TOKEN', 'late refresh failure'),
          { status: 401 },
        );
      }),
    );

    const request = runtime.sdk.authApi.me();
    await refreshStarted;
    runtime.authStore
      .getState()
      .setSession('identity-b-token', replacementUser);
    const replacementEpoch = runtime.authStore.getState().sessionEpoch;
    releaseRefresh();

    await expect(request).rejects.toBeInstanceOf(UnauthorizedError);
    expect(runtime.authStore.getState().accessToken).toBe('identity-b-token');
    expect(runtime.authStore.getState().identity.userId).toBe(replacementUser.id);
    expect(runtime.authStore.getState().sessionEpoch).toBe(replacementEpoch);
  });

  it('tears down UNAUTHORIZED once after SDK refresh processing', async () => {
    runtime.authStore.getState().setSession('stale-token', authResponse('stale-token').user);
    const epochBefore = runtime.authStore.getState().sessionEpoch;
    server.use(
      http.get(ME_URL, () =>
        HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'expired'), { status: 401 }),
      ),
      http.post(REFRESH_URL, () =>
        HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'expired'), { status: 401 }),
      ),
    );

    await expect(runtime.sdk.authApi.me()).rejects.toBeInstanceOf(UnauthorizedError);

    expect(runtime.authStore.getState().lifecycle).toBe('anonymous');
    expect(runtime.authStore.getState().sessionEpoch).toBe(epochBefore + 1);
  });

  // #672 (AUTH-06): through the real interceptor, a transient refresh failure keeps the session.
  it.each([
    ['a 5xx', () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'down'), { status: 503 }), ServerError],
    ['a 429', () => HttpResponse.json(apiErrorBody('RATE_LIMITED', 'slow down'), { status: 429 }), RateLimitError],
    ['an offline network', () => HttpResponse.error(), NetworkError],
  ])('keeps the session when the refresh fails with %s, and the next call refreshes again', async (_label, failure, errorType) => {
    runtime.authStore.getState().setSession('stale-token', primaryUser);
    const epochBefore = runtime.authStore.getState().sessionEpoch;
    let refreshCalls = 0;
    server.use(
      http.get(ME_URL, ({ request }) =>
        request.headers.get('authorization') === 'Bearer fresh-token'
          ? HttpResponse.json(primaryUser)
          : HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'expired'), { status: 401 }),
      ),
      http.post(REFRESH_URL, () => {
        refreshCalls += 1;
        return refreshCalls === 1 ? failure() : HttpResponse.json(authResponse('fresh-token'));
      }),
    );

    await expect(runtime.sdk.authApi.me()).rejects.toBeInstanceOf(errorType);

    expect(runtime.authStore.getState().lifecycle).toBe('authenticated');
    expect(runtime.authStore.getState().accessToken).toBe('stale-token');
    expect(runtime.authStore.getState().sessionEpoch).toBe(epochBefore);

    await expect(runtime.sdk.authApi.me()).resolves.toMatchObject({ id: 'u1' });
    expect(refreshCalls).toBe(2);
    expect(runtime.authStore.getState().accessToken).toBe('fresh-token');
  });

  // auth-service refuses a suspended account's refresh with USER_NOT_ACTIVE (#670); the gateway's
  // ACCOUNT_NOT_ACTIVE never reaches this public route.
  it('settles USER_NOT_ACTIVE as the account-not-active restriction, not anonymous', async () => {
    server.use(
      http.post(REFRESH_URL, () =>
        HttpResponse.json(apiErrorBody('USER_NOT_ACTIVE', 'Account is not active.'), { status: 403 }),
      ),
    );

    await expect(refreshSession()).resolves.toBeNull();

    expect(runtime.authStore.getState().lifecycle).toBe('account-restricted');
    expect(runtime.authStore.getState().restriction).toBe('ACCOUNT_NOT_ACTIVE');
  });

  it('settles ACCOUNT_NOT_VERIFIED without converting it to generic authorization failure', async () => {
    server.use(
      http.post(REFRESH_URL, () =>
        HttpResponse.json(apiErrorBody('ACCOUNT_NOT_VERIFIED', 'unverified'), { status: 403 }),
      ),
    );

    await expect(refreshSession()).resolves.toBeNull();

    expect(runtime.authStore.getState().lifecycle).toBe('account-restricted');
    expect(runtime.authStore.getState().restriction).toBe('ACCOUNT_NOT_VERIFIED');
  });

  // D-P15 (WAUTH-09): before, the session stayed and every call failed as expired. A CSRF refusal is
  // retried once with a fresh token first; a refusal that stays ends the session in this tab, and
  // nothing is revoked.
  it.each([
    ['FORBIDDEN', 1],
    ['CSRF_TOKEN_REQUIRED', 2],
  ])('ends the session in this tab when the refresh is refused with %s, without revoking it', async (code, refreshes) => {
    runtime.authStore.getState().setSession('valid-token', authResponse('valid-token').user);
    let refreshCalls = 0;
    let logoutCalls = 0;
    server.use(
      http.get(ME_URL, () => HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'expired'), { status: 401 })),
      http.get(`${API_BASE}/auth/csrf`, () => HttpResponse.json({ token: 'csrf-token-1' })),
      http.post(REFRESH_URL, () => {
        refreshCalls += 1;
        return HttpResponse.json(apiErrorBody(code, 'refused'), { status: 403 });
      }),
      http.post(`${API_BASE}/auth/logout`, () => {
        logoutCalls += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    await expect(runtime.sdk.authApi.me()).rejects.toBeInstanceOf(UnauthorizedError);

    expect(refreshCalls).toBe(refreshes);
    expect(runtime.authStore.getState()).toMatchObject({
      lifecycle: 'anonymous',
      accessToken: null,
      sessionRenewalRefused: true,
    });
    expect(logoutCalls).toBe(0);
  });
});
