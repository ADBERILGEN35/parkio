/**
 * #670: a suspended account reaches the suspended state through the real api module, for the codes
 * the services emit. auth-service answers USER_NOT_ACTIVE on login and token refresh; the gateway
 * answers ACCOUNT_NOT_ACTIVE on protected routes. The layouts route the suspended state to the wall.
 */
import { AccountNotActiveError } from '@parkio/api-client';
import { useAuthStore } from '@/state/authStore';
import { apiClient, authApi } from '../api';
import { bootstrapSession } from '../auth';
import {
  __resetSecureStoreCoordinatorForTests,
  __setSecureStoreBackendForTests,
  type SecureStoreBackend,
} from '../secureStore';
import { tokenStorage } from '../tokenStorage';

class MemoryBackend implements SecureStoreBackend {
  map = new Map<string, string>();
  async getItemAsync(key: string) {
    return this.map.get(key) ?? null;
  }
  async setItemAsync(key: string, value: string) {
    this.map.set(key, value);
  }
  async deleteItemAsync(key: string) {
    this.map.delete(key);
  }
}

interface Reply {
  readonly status: number;
  readonly data: unknown;
}

let routes: Record<string, () => Reply> = {};

function errorBody(code: string, message = `${code} occurred`) {
  return { code, message, traceId: 'trace-670', timestamp: '2026-11-30T10:00:00Z' };
}

type HttpAdapter = Extract<
  NonNullable<typeof apiClient.defaults.adapter>,
  (...args: never[]) => unknown
>;

/**
 * Answers like the gateway would, error envelope included, without a network. A failed reply has
 * the shape of the HTTP client's response error (`isAxiosError`), which the shared SDK maps; the
 * app never imports the HTTP client itself (architecture guardrail).
 */
const stubAdapter: HttpAdapter = async (config) => {
  const reply = routes[`${config.method?.toUpperCase()} ${config.url}`]?.() ?? {
    status: 404,
    data: errorBody('NOT_FOUND'),
  };
  const response = { status: reply.status, statusText: '', data: reply.data, headers: {}, config };
  if (reply.status < 400) {
    return response;
  }
  throw Object.assign(new Error(`HTTP ${reply.status}`), { isAxiosError: true, config, response });
};

const user = {
  id: 'user-670',
  email: 'driver@parkio.test',
  roles: ['USER'],
  status: 'ACTIVE',
  emailVerified: true,
} as never;

describe('account not active (#670)', () => {
  const originalAdapter = apiClient.defaults.adapter;

  beforeEach(async () => {
    __setSecureStoreBackendForTests(new MemoryBackend());
    __resetSecureStoreCoordinatorForTests();
    await tokenStorage.clearDurable();
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
    routes = {};
    apiClient.defaults.adapter = stubAdapter;
  });

  afterEach(() => {
    apiClient.defaults.adapter = originalAdapter;
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  it('enters the suspended state when login is refused with USER_NOT_ACTIVE', async () => {
    routes['POST /auth/login'] = () => ({
      status: 403,
      data: errorBody('USER_NOT_ACTIVE', 'Account is not active.'),
    });

    await expect(
      authApi.login({ email: 'driver@parkio.test', password: 'password-1' }),
    ).rejects.toBeInstanceOf(AccountNotActiveError);

    expect(useAuthStore.getState().status).toBe('suspended');
  });

  it('ends a cold start suspended when the refresh is refused with USER_NOT_ACTIVE', async () => {
    await tokenStorage.persistSession({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      userId: 'user-670',
    });
    useAuthStore.setState({ status: 'bootstrapping' });
    routes['POST /auth/refresh-token'] = () => ({ status: 403, data: errorBody('USER_NOT_ACTIVE') });

    await bootstrapSession();

    expect(useAuthStore.getState().status).toBe('suspended');
  });

  it('stays suspended, with its tokens, when a mid-session refresh is refused with USER_NOT_ACTIVE', async () => {
    await tokenStorage.persistSession({
      accessToken: 'expired-access',
      refreshToken: 'refresh-1',
      userId: 'user-670',
    });
    useAuthStore.getState().setSession(user);
    routes['GET /users/me'] = () => ({ status: 401, data: errorBody('INVALID_TOKEN') });
    routes['POST /auth/refresh-token'] = () => ({ status: 403, data: errorBody('USER_NOT_ACTIVE') });

    // A refresh refused with a non-401 keeps the session (#672): the call fails with the
    // refresh's own error instead of a generic 401.
    await expect(apiClient.get('/users/me')).rejects.toBeInstanceOf(AccountNotActiveError);

    expect(useAuthStore.getState().status).toBe('suspended');
    // The suspended wall's sign-out revokes this refresh token on the server.
    expect(tokenStorage.getRefreshToken()).toBe('refresh-1');
  });

  it('enters the suspended state when the gateway answers ACCOUNT_NOT_ACTIVE mid-session', async () => {
    await tokenStorage.persistSession({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      userId: 'user-670',
    });
    useAuthStore.getState().setSession(user);
    routes['GET /users/me'] = () => ({
      status: 403,
      data: errorBody('ACCOUNT_NOT_ACTIVE', 'Your account is not active.'),
    });

    await expect(apiClient.get('/users/me')).rejects.toBeInstanceOf(AccountNotActiveError);

    expect(useAuthStore.getState().status).toBe('suspended');
  });
});
