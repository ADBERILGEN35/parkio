/**
 * #665: "Tüm cihazlardan çıkış" through the real api-client interceptors and refresh handler.
 * Only the HTTP adapter is replaced, by a fake gateway that, like the real one, refuses
 * logout-all without a valid access token.
 */

import { waitFor } from '@testing-library/react-native';
import { useAuthStore } from '@/state/authStore';
import {
  gatewayErrorBody,
  installFakeGateway,
  type GatewayRequest,
  type GatewayRoute,
} from '@/test/fakeGateway';
import { signOut } from '../auth';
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

const SESSION_KEY = 'parkio.session.v1';

const user = {
  id: 'user-a',
  email: 'a@parkio.dev',
  roles: ['USER'],
  status: 'ACTIVE',
  emailVerified: true,
} as never;

/** Logout-all is not public at the gateway: it needs a valid access token. */
function logoutAllAccepting(validToken: string, revoked: string[]): GatewayRoute {
  return ({ authorization }) => {
    if (authorization === null) {
      return { status: 401, data: gatewayErrorBody('MISSING_TOKEN') };
    }
    if (authorization !== `Bearer ${validToken}`) {
      return { status: 401, data: gatewayErrorBody('INVALID_TOKEN') };
    }
    revoked.push('all-sessions');
    return { status: 204 };
  };
}

describe('signOut({ allDevices: true }) through the real api client (#665)', () => {
  let backend: MemoryBackend;
  let uninstall: () => void = () => undefined;
  /** Whether this device still held its session when each request went out. */
  let signedInAtRequest: boolean[];

  function gateway(routes: Record<string, GatewayRoute>): GatewayRequest[] {
    const installed = installFakeGateway(routes, () => {
      signedInAtRequest.push(useAuthStore.getState().status === 'authenticated');
    });
    uninstall = installed.uninstall;
    return installed.seen;
  }

  beforeEach(async () => {
    backend = new MemoryBackend();
    __setSecureStoreBackendForTests(backend);
    __resetSecureStoreCoordinatorForTests();
    signedInAtRequest = [];
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
    await tokenStorage.persistSession({
      accessToken: 'access-live',
      refreshToken: 'refresh-live',
      userId: 'user-a',
    });
    useAuthStore.getState().setSession(user);
  });

  afterEach(() => {
    uninstall();
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  function expectSignedOutLocally() {
    expect(tokenStorage.getAccessToken()).toBeNull();
    expect(tokenStorage.getRefreshToken()).toBeNull();
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(backend.map.has(SESSION_KEY)).toBe(false);
  }

  it('calls logout-all with the live access token before it clears the local session', async () => {
    const revoked: string[] = [];
    const seen = gateway({ 'POST /auth/logout-all': logoutAllAccepting('access-live', revoked) });

    const result = await signOut({ allDevices: true });

    expect(seen.map(({ call, authorization }) => `${call} ${authorization}`)).toEqual([
      'POST /auth/logout-all Bearer access-live',
    ]);
    expect(signedInAtRequest).toEqual([true]);
    expect(revoked).toEqual(['all-sessions']);
    expect(result).toEqual({ allDevicesRevoked: true });
    expectSignedOutLocally();
  });

  it('refreshes an expired access token first, then revokes every session', async () => {
    const revoked: string[] = [];
    const seen = gateway({
      'POST /auth/logout-all': logoutAllAccepting('access-fresh', revoked),
      'POST /auth/refresh-token': () => ({
        status: 200,
        data: { accessToken: 'access-fresh', refreshToken: 'refresh-fresh', user },
      }),
    });

    const result = await signOut({ allDevices: true });

    expect(seen.map(({ call, authorization }) => `${call} ${authorization}`)).toEqual([
      'POST /auth/logout-all Bearer access-live',
      'POST /auth/refresh-token Bearer access-live',
      'POST /auth/logout-all Bearer access-fresh',
    ]);
    expect(seen[1].body).toEqual({ refreshToken: 'refresh-live' });
    expect(signedInAtRequest).toEqual([true, true, true]);
    expect(revoked).toEqual(['all-sessions']);
    expect(result).toEqual({ allDevicesRevoked: true });
    // The tokens the refresh rotated in do not outlive the sign-out.
    expectSignedOutLocally();
  });

  it('still signs this device out, and reports it, when logout-all fails', async () => {
    const seen = gateway({
      'POST /auth/logout-all': () => ({ status: 503, data: gatewayErrorBody('SERVICE_UNAVAILABLE') }),
      'POST /auth/logout': () => ({ status: 204 }),
    });

    const result = await signOut({ allDevices: true });

    expect(result).toEqual({ allDevicesRevoked: false });
    // Sent without anybody waiting for its answer (MB-27).
    await waitFor(() =>
      expect(seen.map(({ call }) => call)).toEqual(['POST /auth/logout-all', 'POST /auth/logout']),
    );
    // This device's refresh token is still revoked, as on a plain sign-out.
    expect(seen[1].body).toEqual({ refreshToken: 'refresh-live' });
    expectSignedOutLocally();
  });

  // From the independent review of #691: when logout-all needs a refresh and that refresh fails
  // transiently, the refresh token must survive to revoke this device with the plain sign-out.
  it('still sends the plain sign-out when the refresh after a logout-all 401 fails transiently', async () => {
    const seen = gateway({
      'POST /auth/logout-all': () => ({ status: 401, data: gatewayErrorBody('INVALID_TOKEN') }),
      'POST /auth/refresh-token': () => ({
        status: 503,
        data: gatewayErrorBody('SERVICE_UNAVAILABLE'),
      }),
      'POST /auth/logout': () => ({ status: 204 }),
    });

    const result = await signOut({ allDevices: true });

    expect(result).toEqual({ allDevicesRevoked: false });
    await waitFor(() =>
      expect(seen.map(({ call }) => call)).toEqual([
        'POST /auth/logout-all',
        'POST /auth/refresh-token',
        'POST /auth/logout',
      ]),
    );
    expect(seen[2].body).toEqual({ refreshToken: 'refresh-live' });
    expectSignedOutLocally();
  });

  it('skips the plain sign-out when the refresh after a logout-all 401 is refused (401)', async () => {
    const seen = gateway({
      'POST /auth/logout-all': () => ({ status: 401, data: gatewayErrorBody('INVALID_TOKEN') }),
      'POST /auth/refresh-token': () => ({
        status: 401,
        data: gatewayErrorBody('INVALID_REFRESH_TOKEN'),
      }),
    });

    const result = await signOut({ allDevices: true });

    // The server already refused this device's refresh token: there is nothing left to revoke.
    expect(result).toEqual({ allDevicesRevoked: false });
    expect(seen.map(({ call }) => call)).toEqual(['POST /auth/logout-all', 'POST /auth/refresh-token']);
    expectSignedOutLocally();
  });

  it('keeps the plain sign-out on the refresh token, after the local clear', async () => {
    const seen = gateway({ 'POST /auth/logout': () => ({ status: 204 }) });

    const result = await signOut();

    expect(result).toEqual({ allDevicesRevoked: false });
    await waitFor(() =>
      expect(seen).toEqual([
        { call: 'POST /auth/logout', authorization: null, body: { refreshToken: 'refresh-live' } },
      ]),
    );
    expect(signedInAtRequest).toEqual([false]);
    expectSignedOutLocally();
  });
});
