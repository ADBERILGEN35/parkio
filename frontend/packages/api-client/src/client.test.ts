import type { CreateSpotRequest } from '@parkio/types';
import type { AxiosInstance, InternalAxiosRequestConfig } from 'axios';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAccountApi } from './account';
import { createAuthApi } from './auth';
import {
  createApiClient,
  isRefreshInFlight,
  refreshSession,
  setRefreshHandler,
} from './client';
import { CORRELATION_HEADER } from './correlation';
import {
  AccountNotActiveError,
  ForbiddenError,
  NetworkError,
  RateLimitError,
  ServerError,
  TimeoutError,
  UnauthorizedError,
} from './errors';
import { IDEMPOTENCY_HEADER, createIdempotencyKey } from './idempotency';
import { createParkingApi } from './parking';
import { MemoryTokenStorage } from './token-storage';
import { createUsersApi } from './users';

const BASE = 'http://api.test/api/v1';

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  setRefreshHandler(null);
});
afterAll(() => server.close());

function apiErrorBody(code: string) {
  return {
    code,
    message: `${code} occurred`,
    traceId: 'trace-test',
    timestamp: '2026-06-11T10:00:00Z',
  };
}

function makeClient() {
  const storage = new MemoryTokenStorage();
  const onAuthFailure = vi.fn();
  const client = createApiClient({ baseURL: BASE, tokenStorage: storage, onAuthFailure });
  return { client, storage, onAuthFailure };
}

async function waitUntil(condition: () => boolean) {
  while (!condition()) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('request interceptor', () => {
  it('attaches Authorization when an access token exists', async () => {
    let authHeader: string | null = null;
    server.use(
      http.get(`${BASE}/ping`, ({ request }) => {
        authHeader = request.headers.get('authorization');
        return HttpResponse.json({ ok: true });
      }),
    );

    const { client, storage } = makeClient();
    storage.setTokens({ accessToken: 'token-1' });
    await client.get('/ping');

    expect(authHeader).toBe('Bearer token-1');
  });

  it('omits Authorization when no access token exists', async () => {
    let authHeader: string | null = 'sentinel';
    server.use(
      http.get(`${BASE}/ping`, ({ request }) => {
        authHeader = request.headers.get('authorization');
        return HttpResponse.json({ ok: true });
      }),
    );

    const { client } = makeClient();
    await client.get('/ping');

    expect(authHeader).toBeNull();
  });

  it('attaches a fresh X-Correlation-Id to every request', async () => {
    const correlationIds: Array<string | null> = [];
    server.use(
      http.get(`${BASE}/ping`, ({ request }) => {
        correlationIds.push(request.headers.get(CORRELATION_HEADER));
        return HttpResponse.json({ ok: true });
      }),
    );

    const { client } = makeClient();
    await client.get('/ping');
    await client.get('/ping');

    expect(correlationIds).toHaveLength(2);
    expect(correlationIds[0]).toBeTruthy();
    expect(correlationIds[1]).toBeTruthy();
    expect(correlationIds[0]).not.toBe(correlationIds[1]);
  });

});

describe('401 refresh behavior', () => {
  it('refreshes once on 401 and retries the original request with the new token', async () => {
    const authHeaders: Array<string | null> = [];
    server.use(
      http.get(`${BASE}/users/me`, ({ request }) => {
        const auth = request.headers.get('authorization');
        authHeaders.push(auth);
        if (auth !== 'Bearer fresh-token') {
          return HttpResponse.json(apiErrorBody('INVALID_TOKEN'), { status: 401 });
        }
        return HttpResponse.json({ id: 'user-1' });
      }),
    );

    const { client, storage } = makeClient();
    storage.setTokens({ accessToken: 'stale-token' });
    const refresh = vi.fn(async () => 'fresh-token');
    setRefreshHandler(refresh);

    const response = await client.get('/users/me');

    expect(response.data).toEqual({ id: 'user-1' });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(authHeaders).toEqual(['Bearer stale-token', 'Bearer fresh-token']);
  });

  it('never triggers a refresh for a 401 from the CSRF token read', async () => {
    server.use(
      http.get(`${BASE}/auth/csrf`, () => HttpResponse.json(apiErrorBody('MISSING_TOKEN'), { status: 401 })),
    );
    const { client, storage } = makeClient();
    storage.setTokens({ accessToken: 'stale-token' });
    const refresh = vi.fn(async () => 'fresh-token');
    setRefreshHandler(refresh);

    await expect(client.get('/auth/csrf')).rejects.toBeInstanceOf(UnauthorizedError);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shares a single in-flight refresh across concurrent 401s', async () => {
    let staleResponses = 0;
    server.use(
      http.get(`${BASE}/users/me`, ({ request }) => {
        if (request.headers.get('authorization') !== 'Bearer fresh-token') {
          staleResponses += 1;
          return HttpResponse.json(apiErrorBody('INVALID_TOKEN'), { status: 401 });
        }
        return HttpResponse.json({ id: 'user-1' });
      }),
    );

    const { client, storage } = makeClient();
    storage.setTokens({ accessToken: 'stale-token' });
    // Hold the refresh open until both requests have received their 401, so both
    // are forced to await the same in-flight promise.
    const refresh = vi.fn(async () => {
      await waitUntil(() => staleResponses === 2);
      return 'fresh-token';
    });
    setRefreshHandler(refresh);

    const [a, b] = await Promise.all([client.get('/users/me'), client.get('/users/me')]);

    expect(a.data).toEqual({ id: 'user-1' });
    expect(b.data).toEqual({ id: 'user-1' });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('hard-logs-out via onAuthFailure when refresh fails', async () => {
    server.use(
      http.get(`${BASE}/users/me`, () =>
        HttpResponse.json(apiErrorBody('INVALID_TOKEN'), { status: 401 }),
      ),
    );

    const { client, storage, onAuthFailure } = makeClient();
    storage.setTokens({ accessToken: 'stale-token' });
    setRefreshHandler(vi.fn(async () => null));

    await expect(client.get('/users/me')).rejects.toBeInstanceOf(UnauthorizedError);
    expect(onAuthFailure).toHaveBeenCalledTimes(1);
  });

  // #672 (AUTH-06): only a definite 401 from the refresh endpoint ends the session.
  it.each([
    ['a 5xx', () => new ServerError(503, apiErrorBody('SERVICE_UNAVAILABLE'))],
    ['a 429', () => new RateLimitError(apiErrorBody('RATE_LIMITED'))],
    ['a timeout', () => new TimeoutError('Request timed out.', { timeoutMs: 30_000 })],
    ['an offline network', () => new NetworkError('Network Error')],
  ])('keeps the session when the refresh fails with %s, and the next call refreshes again', async (_label, transient) => {
    const authHeaders: Array<string | null> = [];
    server.use(
      http.get(`${BASE}/users/me`, ({ request }) => {
        const auth = request.headers.get('authorization');
        authHeaders.push(auth);
        if (auth !== 'Bearer fresh-token') {
          return HttpResponse.json(apiErrorBody('INVALID_TOKEN'), { status: 401 });
        }
        return HttpResponse.json({ id: 'user-1' });
      }),
    );
    const { client, storage, onAuthFailure } = makeClient();
    storage.setTokens({ accessToken: 'stale-token' });
    const failure = transient();
    const refresh = vi.fn<() => Promise<string | null>>().mockRejectedValueOnce(failure);
    refresh.mockResolvedValueOnce('fresh-token');
    setRefreshHandler(refresh);

    await expect(client.get('/users/me')).rejects.toBe(failure);
    expect(onAuthFailure).not.toHaveBeenCalled();
    expect(storage.getAccessToken()).toBe('stale-token');

    const response = await client.get('/users/me');

    expect(response.data).toEqual({ id: 'user-1' });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(authHeaders).toEqual(['Bearer stale-token', 'Bearer stale-token', 'Bearer fresh-token']);
    expect(onAuthFailure).not.toHaveBeenCalled();
  });

  it('hard-logs-out when the refresh handler rejects with a 401 from the refresh endpoint', async () => {
    server.use(
      http.get(`${BASE}/users/me`, () =>
        HttpResponse.json(apiErrorBody('INVALID_TOKEN'), { status: 401 }),
      ),
    );
    const { client, storage, onAuthFailure } = makeClient();
    storage.setTokens({ accessToken: 'stale-token' });
    setRefreshHandler(
      vi.fn(async () => {
        throw new UnauthorizedError(apiErrorBody('INVALID_REFRESH_TOKEN'));
      }),
    );

    await expect(client.get('/users/me')).rejects.toBeInstanceOf(UnauthorizedError);
    expect(onAuthFailure).toHaveBeenCalledTimes(1);
  });

  it.each(['/auth/login', '/auth/register', '/auth/refresh-token', '/auth/logout'])(
    'does not refresh on 401 from exempt path %s',
    async (path) => {
      server.use(
        http.post(`${BASE}${path}`, () =>
          HttpResponse.json(apiErrorBody('INVALID_CREDENTIALS'), { status: 401 }),
        ),
      );

      const { client } = makeClient();
      const refresh = vi.fn(async () => 'fresh-token');
      setRefreshHandler(refresh);

      await expect(client.post(path, {})).rejects.toBeInstanceOf(UnauthorizedError);
      expect(refresh).not.toHaveBeenCalled();
    },
  );

  // A token code: only the path rule can keep these from refreshing (INVALID_CREDENTIALS never refreshes).
  it.each([
    '/auth/login',
    '/auth/register',
    '/auth/refresh-token',
    '/auth/logout',
    '/auth/refresh-token?source=test',
  ])('does not refresh a token 401 from exempt path %s', async (path) => {
    server.use(
      http.post(`${BASE}${path.split('?')[0]}`, () =>
        HttpResponse.json(apiErrorBody('INVALID_TOKEN'), { status: 401 }),
      ),
    );

    const { client, onAuthFailure } = makeClient();
    const refresh = vi.fn(async () => 'fresh-token');
    setRefreshHandler(refresh);

    await expect(client.post(path, {})).rejects.toBeInstanceOf(UnauthorizedError);
    expect(refresh).not.toHaveBeenCalled();
    expect(onAuthFailure).not.toHaveBeenCalled();
  });

  // #665: '/auth/logout-all' contains '/auth/logout', but it is authorized by the access token.
  it('refreshes a 401 from /auth/logout-all and retries it with the new token', async () => {
    const authHeaders: Array<string | null> = [];
    server.use(
      http.post(`${BASE}/auth/logout-all`, ({ request }) => {
        const auth = request.headers.get('authorization');
        authHeaders.push(auth);
        if (auth !== 'Bearer fresh-token') {
          return HttpResponse.json(apiErrorBody('INVALID_TOKEN'), { status: 401 });
        }
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const { client, storage, onAuthFailure } = makeClient();
    storage.setTokens({ accessToken: 'stale-token' });
    const refresh = vi.fn(async () => 'fresh-token');
    setRefreshHandler(refresh);

    await createAuthApi(client).logoutAll();

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(authHeaders).toEqual(['Bearer stale-token', 'Bearer fresh-token']);
    expect(onAuthFailure).not.toHaveBeenCalled();
  });
});

/**
 * #670: an account that may not be used is reported by auth-service as 403 USER_NOT_ACTIVE (login,
 * token refresh, change password) and by the gateway as 403 ACCOUNT_NOT_ACTIVE (protected routes).
 * Both must reach the app's suspended state through onAccountNotActive.
 */
describe('403 for an account that is not active', () => {
  function makeAccountClient() {
    const storage = new MemoryTokenStorage();
    const onAuthFailure = vi.fn();
    const onAccountNotActive = vi.fn();
    const client = createApiClient({
      baseURL: BASE,
      tokenStorage: storage,
      onAuthFailure,
      onAccountNotActive,
    });
    return { client, storage, onAuthFailure, onAccountNotActive };
  }

  it('reports auth-service USER_NOT_ACTIVE at login', async () => {
    server.use(
      http.post(`${BASE}/auth/login`, () =>
        HttpResponse.json(apiErrorBody('USER_NOT_ACTIVE'), { status: 403 }),
      ),
    );
    const { client, onAccountNotActive, onAuthFailure } = makeAccountClient();

    await expect(
      createAuthApi(client).login({ email: 'driver@parkio.test', password: 'password-1' }),
    ).rejects.toBeInstanceOf(AccountNotActiveError);
    expect(onAccountNotActive).toHaveBeenCalledTimes(1);
    expect(onAuthFailure).not.toHaveBeenCalled();
  });

  it('reports auth-service USER_NOT_ACTIVE at token refresh', async () => {
    server.use(
      http.post(`${BASE}/auth/refresh-token`, () =>
        HttpResponse.json(apiErrorBody('USER_NOT_ACTIVE'), { status: 403 }),
      ),
    );
    const { client, onAccountNotActive } = makeAccountClient();

    await expect(createAuthApi(client).refresh('refresh-1')).rejects.toBeInstanceOf(
      AccountNotActiveError,
    );
    expect(onAccountNotActive).toHaveBeenCalledTimes(1);
  });

  it('reports the gateway ACCOUNT_NOT_ACTIVE on a protected route', async () => {
    server.use(
      http.get(`${BASE}/users/me`, () =>
        HttpResponse.json(apiErrorBody('ACCOUNT_NOT_ACTIVE'), { status: 403 }),
      ),
    );
    const { client, storage, onAccountNotActive } = makeAccountClient();
    storage.setTokens({ accessToken: 'token-1' });

    await expect(client.get('/users/me')).rejects.toBeInstanceOf(AccountNotActiveError);
    expect(onAccountNotActive).toHaveBeenCalledTimes(1);
  });

  it('leaves other 403s to the caller', async () => {
    server.use(
      http.get(`${BASE}/users/me`, () =>
        HttpResponse.json(apiErrorBody('FORBIDDEN'), { status: 403 }),
      ),
    );
    const { client, storage, onAccountNotActive } = makeAccountClient();
    storage.setTokens({ accessToken: 'token-1' });

    await expect(client.get('/users/me')).rejects.toBeInstanceOf(ForbiddenError);
    expect(onAccountNotActive).not.toHaveBeenCalled();
  });
});

describe('Idempotency-Key on the refresh-and-resend path', () => {
  interface KeyedAttempt {
    authorization: string | null;
    idempotencyKey: string | null;
    correlationId: string | null;
    body: unknown;
  }

  const spotBody: CreateSpotRequest = {
    mediaId: 'media-resend-1',
    latitude: 41.0,
    longitude: 29.0,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
  };

  it.each(['INVALID_TOKEN', 'TOKEN_REVOKED', 'MISSING_TOKEN'])(
    'resends a keyed write with the same Idempotency-Key after a gateway 401 %s',
    async (code) => {
      const attempts: KeyedAttempt[] = [];
      server.use(
        http.post(`${BASE}/parking/spots`, async ({ request }) => {
          const authorization = request.headers.get('authorization');
          attempts.push({
            authorization,
            idempotencyKey: request.headers.get(IDEMPOTENCY_HEADER),
            correlationId: request.headers.get(CORRELATION_HEADER),
            body: await request.json(),
          });
          return authorization === 'Bearer fresh-token'
            ? HttpResponse.json({ id: 'spot-1' }, { status: 201 })
            : HttpResponse.json(apiErrorBody(code), { status: 401 });
        }),
      );
      const { client, storage, onAuthFailure } = makeClient();
      storage.setTokens({ accessToken: 'stale-token' });
      const refresh = vi.fn(async () => 'fresh-token');
      setRefreshHandler(refresh);
      const key = createIdempotencyKey();

      await expect(createParkingApi(client).createParkingSpot(spotBody, key)).resolves.toEqual({
        id: 'spot-1',
      });

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(attempts.map((attempt) => attempt.authorization)).toEqual([
        'Bearer stale-token',
        'Bearer fresh-token',
      ]);
      // The resend is the same write: a new key would make the gateway apply it a second time.
      expect(attempts.map((attempt) => attempt.idempotencyKey)).toEqual([key, key]);
      expect(attempts.map((attempt) => attempt.body)).toEqual([spotBody, spotBody]);
      // X-Correlation-Id, by design, is regenerated on every attempt.
      expect(attempts[0]?.correlationId).toBeTruthy();
      expect(attempts[1]?.correlationId).toBeTruthy();
      expect(attempts[1]?.correlationId).not.toBe(attempts[0]?.correlationId);
      expect(onAuthFailure).not.toHaveBeenCalled();
    },
  );
});

describe('401 from a failed password check (INVALID_CREDENTIALS)', () => {
  interface Attempt {
    authorization: string | null;
    body: unknown;
  }

  const changePasswordBody = {
    currentPassword: 'wrong-password',
    newPassword: 'Testtest-testtest-1A',
  };
  const deleteAccountBody = { password: 'wrong-password' };

  /** Records every attempt on `method path`; `answer` picks the response from the bearer token. */
  function passwordCheckEndpoint(
    method: 'post' | 'delete',
    path: string,
    answer: (authorization: string | null) => Response,
  ): Attempt[] {
    const attempts: Attempt[] = [];
    server.use(
      http[method](`${BASE}${path}`, async ({ request }) => {
        const authorization = request.headers.get('authorization');
        attempts.push({ authorization, body: await request.json() });
        return answer(authorization);
      }),
    );
    return attempts;
  }

  const passwordChecks = [
    {
      name: 'POST /auth/change-password',
      method: 'post' as const,
      path: '/auth/change-password',
      body: changePasswordBody,
      send: (client: AxiosInstance) =>
        createAuthApi(client).changePassword(changePasswordBody),
    },
    {
      name: 'DELETE /account',
      method: 'delete' as const,
      path: '/account',
      body: deleteAccountBody,
      send: (client: AxiosInstance) =>
        createAccountApi(client).requestDeletion(deleteAccountBody),
    },
  ];

  it.each(passwordChecks)(
    'surfaces a wrong password on $name without a refresh or a resend',
    async ({ method, path, body, send }) => {
      // auth-service counts each evaluated wrong password on the login throttle (#557), and a throttled
      // attempt gets this same answer: one submission must reach the password check exactly once.
      const attempts = passwordCheckEndpoint(method, path, () =>
        HttpResponse.json(apiErrorBody('INVALID_CREDENTIALS'), { status: 401 }),
      );
      const { client, storage, onAuthFailure } = makeClient();
      storage.setTokens({ accessToken: 'token-a' });
      const refresh = vi.fn(async () => 'fresh-token');
      setRefreshHandler(refresh);

      const pending = send(client);

      await expect(pending).rejects.toBeInstanceOf(UnauthorizedError);
      await expect(pending).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
      expect(refresh).not.toHaveBeenCalled();
      expect(attempts).toEqual([{ authorization: 'Bearer token-a', body }]);
      expect(storage.getAccessToken()).toBe('token-a');
      expect(onAuthFailure).not.toHaveBeenCalled();
    },
  );

  it.each(['INVALID_TOKEN', 'TOKEN_REVOKED', 'MISSING_TOKEN'])(
    'still refreshes once and resends once after a gateway 401 %s on change-password',
    async (code) => {
      const attempts = passwordCheckEndpoint('post', '/auth/change-password', (authorization) =>
        authorization === 'Bearer fresh-token'
          ? new HttpResponse(null, { status: 204 })
          : HttpResponse.json(apiErrorBody(code), { status: 401 }),
      );
      const { client, storage, onAuthFailure } = makeClient();
      storage.setTokens({ accessToken: 'stale-token' });
      const refresh = vi.fn(async () => 'fresh-token');
      setRefreshHandler(refresh);

      await expect(createAuthApi(client).changePassword(changePasswordBody)).resolves.toBeUndefined();

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(attempts).toEqual([
        { authorization: 'Bearer stale-token', body: changePasswordBody },
        { authorization: 'Bearer fresh-token', body: changePasswordBody },
      ]);
      expect(onAuthFailure).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: 'an empty body', unauthorized: () => new HttpResponse(null, { status: 401 }) },
    {
      name: 'a non-JSON body',
      unauthorized: () =>
        new HttpResponse('<html><body>401</body></html>', {
          status: 401,
          headers: { 'Content-Type': 'text/html' },
        }),
    },
  ])(
    'still refreshes once and resends once after a 401 with $name (no Parkio error code)',
    async ({ unauthorized }) => {
      // toParkioError maps an unparseable body to UNKNOWN_ERROR: only the parsed code
      // INVALID_CREDENTIALS stops the refresh, so this keeps the previous behaviour.
      const attempts = passwordCheckEndpoint('post', '/auth/change-password', (authorization) =>
        authorization === 'Bearer fresh-token'
          ? new HttpResponse(null, { status: 204 })
          : unauthorized(),
      );
      const { client, storage, onAuthFailure } = makeClient();
      storage.setTokens({ accessToken: 'stale-token' });
      const refresh = vi.fn(async () => 'fresh-token');
      setRefreshHandler(refresh);

      await expect(createAuthApi(client).changePassword(changePasswordBody)).resolves.toBeUndefined();

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(attempts.map((attempt) => attempt.authorization)).toEqual([
        'Bearer stale-token',
        'Bearer fresh-token',
      ]);
      expect(onAuthFailure).not.toHaveBeenCalled();
    },
  );

  it('checks the password once when the access token had expired: one refresh, one resend', async () => {
    // The gateway rejects the expired token before auth-service sees the password; only the resend
    // under the refreshed token is evaluated, and its INVALID_CREDENTIALS is surfaced as is.
    const attempts = passwordCheckEndpoint('post', '/auth/change-password', (authorization) =>
      authorization === 'Bearer fresh-token'
        ? HttpResponse.json(apiErrorBody('INVALID_CREDENTIALS'), { status: 401 })
        : HttpResponse.json(apiErrorBody('INVALID_TOKEN'), { status: 401 }),
    );
    const { client, storage, onAuthFailure } = makeClient();
    storage.setTokens({ accessToken: 'stale-token' });
    const refresh = vi.fn(async () => 'fresh-token');
    setRefreshHandler(refresh);

    const pending = createAuthApi(client).changePassword(changePasswordBody);

    await expect(pending).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(attempts.map((attempt) => attempt.authorization)).toEqual([
      'Bearer stale-token',
      'Bearer fresh-token',
    ]);
    expect(onAuthFailure).not.toHaveBeenCalled();
  });
});

describe('per-request auth binding', () => {
  interface Attempt {
    authorization: string | null;
    body: unknown;
  }

  /** PATCH /users/me accepted only for `validToken`; every attempt is recorded. */
  function patchEndpoint(validToken: string) {
    const attempts: Attempt[] = [];
    server.use(
      http.patch(`${BASE}/users/me`, async ({ request }) => {
        const authorization = request.headers.get('authorization');
        attempts.push({ authorization, body: await request.json() });
        if (authorization !== `Bearer ${validToken}`) {
          return HttpResponse.json(apiErrorBody('INVALID_TOKEN'), { status: 401 });
        }
        return HttpResponse.json({ ok: true });
      }),
    );
    return attempts;
  }

  it('stamps the bound token even when storage switched to another identity', async () => {
    const attempts = patchEndpoint('token-a');
    const { client, storage } = makeClient();
    storage.setTokens({ accessToken: 'token-a' });
    const pending = createUsersApi(client).updateMyProfileAs(
      { accessToken: 'token-a' },
      { displayName: 'A' },
    );
    // Before the (asynchronous) request interceptor runs.
    storage.setTokens({ accessToken: 'token-b' });
    await pending;

    expect(attempts).toEqual([{ authorization: 'Bearer token-a', body: { displayName: 'A' } }]);
  });

  it('keeps unbound requests on the token present when the interceptor runs', async () => {
    const attempts = patchEndpoint('token-b');
    const { client, storage } = makeClient();
    storage.setTokens({ accessToken: 'token-a' });
    const pending = createUsersApi(client).updateMyProfile({ displayName: 'X' });
    storage.setTokens({ accessToken: 'token-b' });
    await pending;

    expect(attempts.map((a) => a.authorization)).toEqual(['Bearer token-b']);
  });

  it('never retries a bound request without allowRetry, but still syncs the refreshed token', async () => {
    const attempts = patchEndpoint('token-b2');
    const { client, storage, onAuthFailure } = makeClient();
    storage.setTokens({ accessToken: 'token-a' });
    const refresh = vi.fn(async () => 'token-b2');
    setRefreshHandler(refresh);

    await expect(
      createUsersApi(client).updateMyProfileAs(
        { accessToken: 'token-a' },
        { displayName: 'A' },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedError);

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(attempts.map((a) => a.authorization)).toEqual(['Bearer token-a']);
    expect(storage.getAccessToken()).toBe('token-b2');
    // The refreshed session is valid; this is not a hard logout.
    expect(onAuthFailure).not.toHaveBeenCalled();
  });

  it('does not retry when allowRetry rejects the refreshed session', async () => {
    const attempts = patchEndpoint('token-b2');
    const { client, storage } = makeClient();
    storage.setTokens({ accessToken: 'token-a' });
    setRefreshHandler(async () => 'token-b2');
    const allowRetry = vi.fn(() => false);

    await expect(
      createUsersApi(client).updateMyProfileAs(
        { accessToken: 'token-a', allowRetry },
        { displayName: 'A' },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedError);

    expect(allowRetry).toHaveBeenCalledWith('token-b2');
    expect(attempts.map((a) => a.authorization)).toEqual(['Bearer token-a']);
  });

  it('retries once under the refreshed token when allowRetry confirms the identity', async () => {
    const attempts = patchEndpoint('token-a2');
    const { client, storage } = makeClient();
    storage.setTokens({ accessToken: 'token-a' });
    setRefreshHandler(async () => 'token-a2');

    await expect(
      createUsersApi(client).updateMyProfileAs(
        { accessToken: 'token-a', allowRetry: () => true },
        { displayName: 'A' },
      ),
    ).resolves.toEqual({ ok: true });

    expect(attempts).toEqual([
      { authorization: 'Bearer token-a', body: { displayName: 'A' } },
      { authorization: 'Bearer token-a2', body: { displayName: 'A' } },
    ]);
  });

  it('still hard-logs-out a bound request when refresh fails', async () => {
    patchEndpoint('never');
    const { client, storage, onAuthFailure } = makeClient();
    storage.setTokens({ accessToken: 'token-a' });
    setRefreshHandler(async () => null);

    await expect(
      createUsersApi(client).updateMyProfileAs(
        { accessToken: 'token-a', allowRetry: () => true },
        { displayName: 'A' },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedError);
    expect(onAuthFailure).toHaveBeenCalledTimes(1);
  });
});

// #777: an app that tells the client its session generation gets every replay bound to the session
// the request was sent under. A refresh that rotates the token keeps the generation; a sign-in or a
// sign-out in the app changes it.
describe('replays bound to the session generation', () => {
  interface Attempt {
    authorization: string | null;
    body: unknown;
  }

  /** PATCH /users/me accepted only for `validToken`; every attempt is recorded. */
  function patchEndpoint(validToken: string) {
    const attempts: Attempt[] = [];
    server.use(
      http.patch(`${BASE}/users/me`, async ({ request }) => {
        const authorization = request.headers.get('authorization');
        attempts.push({ authorization, body: await request.json() });
        if (authorization !== `Bearer ${validToken}`) {
          return HttpResponse.json(apiErrorBody('INVALID_TOKEN'), { status: 401 });
        }
        return HttpResponse.json({ ok: true });
      }),
    );
    return attempts;
  }

  function makeClientWithGeneration() {
    const storage = new MemoryTokenStorage();
    const onAuthFailure = vi.fn();
    const onAccountNotActive = vi.fn();
    let generation = 1;
    const client = createApiClient({
      baseURL: BASE,
      tokenStorage: storage,
      onAuthFailure,
      onAccountNotActive,
      sessionGeneration: () => generation,
    });
    const startAnotherSession = () => {
      generation += 1;
    };
    return { client, storage, onAuthFailure, onAccountNotActive, startAnotherSession };
  }

  it('replays a request once after a refresh within the same session', async () => {
    const attempts = patchEndpoint('token-a2');
    const { client, storage } = makeClientWithGeneration();
    storage.setTokens({ accessToken: 'token-a' });
    setRefreshHandler(async () => 'token-a2');

    await expect(createUsersApi(client).updateMyProfile({ displayName: 'A' })).resolves.toEqual({
      ok: true,
    });

    expect(attempts.map((a) => a.authorization)).toEqual(['Bearer token-a', 'Bearer token-a2']);
  });

  it('does not replay a request sent under an earlier session', async () => {
    const attempts = patchEndpoint('token-b');
    const { client, storage, onAuthFailure, startAnotherSession } = makeClientWithGeneration();
    storage.setTokens({ accessToken: 'token-a' });
    // By the time the refresh answers, the app has a session other than the request's.
    setRefreshHandler(async () => {
      startAnotherSession();
      return 'token-b';
    });

    await expect(createUsersApi(client).updateMyProfile({ displayName: 'A' })).rejects.toBeInstanceOf(
      UnauthorizedError,
    );

    expect(attempts.map((a) => a.authorization)).toEqual(['Bearer token-a']);
    // That other session is fine: this is not a hard logout.
    expect(onAuthFailure).not.toHaveBeenCalled();
  });

  it('does not replay a bound request sent under an earlier session either', async () => {
    const attempts = patchEndpoint('token-a2');
    const { client, storage, startAnotherSession } = makeClientWithGeneration();
    storage.setTokens({ accessToken: 'token-a' });
    setRefreshHandler(async () => {
      startAnotherSession();
      return 'token-a2';
    });
    const allowRetry = vi.fn(() => true);

    await expect(
      createUsersApi(client).updateMyProfileAs({ accessToken: 'token-a', allowRetry }, { displayName: 'A' }),
    ).rejects.toBeInstanceOf(UnauthorizedError);

    expect(attempts.map((a) => a.authorization)).toEqual(['Bearer token-a']);
    // The session check comes first: the caller is not even asked.
    expect(allowRetry).not.toHaveBeenCalled();
  });

  it('replays, of two requests that share one refresh, only the one sent under the current session', async () => {
    const attempts = patchEndpoint('token-b');
    const { client, storage, startAnotherSession } = makeClientWithGeneration();
    let answerRefresh: (token: string) => void = () => undefined;
    const refresh = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          answerRefresh = resolve;
        }),
    );
    setRefreshHandler(refresh);
    // Each request as the client sends it. On a 401 the client marks the request for its one retry
    // (`_retry`) in the same synchronous step as it calls `refreshSession()`, so once a request
    // carries that mark it waits on the refresh.
    const sent: Array<InternalAxiosRequestConfig & { _retry?: boolean }> = [];
    client.interceptors.request.use((config) => {
      sent.push(config);
      return config;
    });
    const users = createUsersApi(client);

    // Sent under the first session; its 401 starts the refresh.
    storage.setTokens({ accessToken: 'token-a' });
    const first = users.updateMyProfile({ displayName: 'A' }).then(
      () => 'saved',
      (error: unknown) => error,
    );
    await waitUntil(() => refresh.mock.calls.length === 1);
    // Another session starts, and a request sent under it joins the refresh still out.
    startAnotherSession();
    storage.setTokens({ accessToken: 'token-b-expired' });
    const second = users.updateMyProfile({ displayName: 'B' });
    await waitUntil(() => sent[1]?._retry === true);
    answerRefresh('token-b');

    await expect(second).resolves.toEqual({ ok: true });
    await expect(first).resolves.toBeInstanceOf(UnauthorizedError);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(attempts).toEqual([
      { authorization: 'Bearer token-a', body: { displayName: 'A' } },
      { authorization: 'Bearer token-b-expired', body: { displayName: 'B' } },
      { authorization: 'Bearer token-b', body: { displayName: 'B' } },
    ]);
  });

  // #786: a request acts only on the session it was sent under, before the refresh as after it. A
  // refresh for a session that has already ended would rotate the current session's token for
  // nothing, and a failed one would end a session the request never belonged to.
  describe('a 401 for a session that has ended (#786)', () => {
    /** PATCH /users/me, answered with a 401 only when the test lets it. */
    function heldPatchEndpoint() {
      const attempts: Attempt[] = [];
      let answer: () => void = () => undefined;
      server.use(
        http.patch(`${BASE}/users/me`, async ({ request }) => {
          attempts.push({ authorization: request.headers.get('authorization'), body: await request.json() });
          await new Promise<void>((resolve) => {
            answer = resolve;
          });
          return HttpResponse.json(apiErrorBody('TOKEN_REVOKED'), { status: 401 });
        }),
      );
      return { attempts, answer401: () => answer() };
    }

    it.each([
      [
        'another session is live',
        (storage: MemoryTokenStorage) => storage.setTokens({ accessToken: 'token-b' }),
        'token-b2',
      ],
      ['no session is left', (storage: MemoryTokenStorage) => storage.clearTokens(), null],
    ])(
      'fails with its own 401, without a refresh or a hard logout, when %s by the time it arrives',
      async (_label, afterwards, refreshed) => {
        const { attempts, answer401 } = heldPatchEndpoint();
        const { client, storage, onAuthFailure, startAnotherSession } = makeClientWithGeneration();
        storage.setTokens({ accessToken: 'token-a' });
        const refresh = vi.fn(async () => refreshed);
        setRefreshHandler(refresh);

        const saved = createUsersApi(client).updateMyProfile({ displayName: 'A' });
        await waitUntil(() => attempts.length === 1);
        // The request's session ends, and another may start, before its 401 arrives.
        startAnotherSession();
        afterwards(storage);
        answer401();

        await expect(saved).rejects.toMatchObject({ code: 'TOKEN_REVOKED', traceId: 'trace-test' });
        expect(refresh).not.toHaveBeenCalled();
        expect(onAuthFailure).not.toHaveBeenCalled();
        expect(attempts).toHaveLength(1);
      },
    );

    it.each([
      ['finds no session', () => Promise.resolve(null)],
      [
        'is refused with a 401',
        () => Promise.reject(new UnauthorizedError(apiErrorBody('INVALID_REFRESH_TOKEN'))),
      ],
    ])(
      'fails with its own 401, without a hard logout, when its session ends while a refresh that %s runs',
      async (_label, outcome) => {
        const attempts = patchEndpoint('token-never');
        const { client, storage, onAuthFailure, startAnotherSession } = makeClientWithGeneration();
        storage.setTokens({ accessToken: 'token-a' });
        setRefreshHandler(async () => {
          // A sign-out in the app, say, while the refresh runs.
          startAnotherSession();
          return outcome();
        });

        await expect(
          createUsersApi(client).updateMyProfile({ displayName: 'A' }),
        ).rejects.toMatchObject({ code: 'INVALID_TOKEN', traceId: 'trace-test' });
        expect(onAuthFailure).not.toHaveBeenCalled();
        expect(attempts).toHaveLength(1);
      },
    );

    it('still ends the session when a refresh within it fails', async () => {
      patchEndpoint('token-never');
      const { client, storage, onAuthFailure } = makeClientWithGeneration();
      storage.setTokens({ accessToken: 'token-a' });
      setRefreshHandler(async () => null);

      await expect(
        createUsersApi(client).updateMyProfile({ displayName: 'A' }),
      ).rejects.toMatchObject({ message: 'Session expired. Please sign in again.' });
      expect(onAuthFailure).toHaveBeenCalledTimes(1);
    });
  });

  // #801: a 403 for an account that is not active acts only on the session its request was sent
  // under, like a 401. The #670 tests above cover a client without the option.
  describe('a 403 for an account that is not active (#801)', () => {
    /** `method path`, answered with a 403 `code` only when the test lets it. */
    function held403(method: 'get' | 'post', path: string, code: string) {
      let sent = 0;
      let answer: () => void = () => undefined;
      server.use(
        http[method](`${BASE}${path}`, async () => {
          sent += 1;
          await new Promise<void>((resolve) => {
            answer = resolve;
          });
          return HttpResponse.json(apiErrorBody(code), { status: 403 });
        }),
      );
      return { sentCount: () => sent, answer403: () => answer() };
    }

    it('reports a 403 for the session the request was sent under', async () => {
      server.use(
        http.get(`${BASE}/users/me`, () =>
          HttpResponse.json(apiErrorBody('ACCOUNT_NOT_ACTIVE'), { status: 403 }),
        ),
      );
      const { client, storage, onAccountNotActive } = makeClientWithGeneration();
      storage.setTokens({ accessToken: 'token-a' });

      await expect(client.get('/users/me')).rejects.toBeInstanceOf(AccountNotActiveError);
      expect(onAccountNotActive).toHaveBeenCalledTimes(1);
    });

    it('does not report a 403 that arrives after its session has ended', async () => {
      const { sentCount, answer403 } = held403('get', '/users/me', 'ACCOUNT_NOT_ACTIVE');
      const { client, storage, onAccountNotActive, startAnotherSession } = makeClientWithGeneration();
      storage.setTokens({ accessToken: 'token-a' });

      const loaded = client.get('/users/me');
      await waitUntil(() => sentCount() === 1);
      // A signs out and B signs in before A's 403 arrives.
      startAnotherSession();
      storage.setTokens({ accessToken: 'token-b' });
      answer403();

      await expect(loaded).rejects.toMatchObject({ code: 'ACCOUNT_NOT_ACTIVE', traceId: 'trace-test' });
      expect(onAccountNotActive).not.toHaveBeenCalled();
    });

    it("does not report the 403 of an ended session's refresh call, and the request that waited on it gets that 403", async () => {
      patchEndpoint('token-never');
      const { sentCount, answer403 } = held403('post', '/auth/refresh-token', 'USER_NOT_ACTIVE');
      const { client, storage, onAuthFailure, onAccountNotActive, startAnotherSession } =
        makeClientWithGeneration();
      storage.setTokens({ accessToken: 'token-a' });
      setRefreshHandler(async () => (await createAuthApi(client).refresh('refresh-a')).accessToken);

      const saved = createUsersApi(client).updateMyProfile({ displayName: 'A' });
      await waitUntil(() => sentCount() === 1);
      // A's refresh call is out when A signs out and B signs in.
      startAnotherSession();
      storage.setTokens({ accessToken: 'token-b' });
      answer403();

      await expect(saved).rejects.toMatchObject({ code: 'USER_NOT_ACTIVE', traceId: 'trace-test' });
      expect(onAccountNotActive).not.toHaveBeenCalled();
      expect(onAuthFailure).not.toHaveBeenCalled();
    });
  });
});

describe('refreshSession single-flight coordinator', () => {
  it('resolves null when no handler is configured', async () => {
    setRefreshHandler(null);
    await expect(refreshSession()).resolves.toBeNull();
    expect(isRefreshInFlight()).toBe(false);
  });

  it('collapses concurrent callers into one handler invocation', async () => {
    let release: (token: string) => void = () => {};
    const refresh = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    setRefreshHandler(refresh);

    const a = refreshSession();
    const b = refreshSession();
    const c = refreshSession();
    expect(isRefreshInFlight()).toBe(true);

    release('shared-token');
    await expect(Promise.all([a, b, c])).resolves.toEqual([
      'shared-token',
      'shared-token',
      'shared-token',
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
    // In-flight promise is cleared after settling.
    expect(isRefreshInFlight()).toBe(false);
  });

  it('starts a fresh request once the previous one has settled', async () => {
    const refresh = vi.fn(async () => 'token');
    setRefreshHandler(refresh);

    await refreshSession();
    await refreshSession();

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('rejects all shared callers once and clears in-flight on handler failure', async () => {
    const refresh = vi.fn(async () => {
      throw new Error('refresh boom');
    });
    setRefreshHandler(refresh);

    const a = refreshSession();
    const b = refreshSession();

    await expect(a).rejects.toThrow('refresh boom');
    await expect(b).rejects.toThrow('refresh boom');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(isRefreshInFlight()).toBe(false);
  });
});
