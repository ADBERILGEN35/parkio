/**
 * #786: a request acts only on the session it was sent under, through the real api client, refresh
 * handler, sign-in and sign-out. Only the HTTP adapter is replaced, by a fake gateway.
 */

import { UnauthorizedError } from '@parkio/api-client';
import type { AuthResponse } from '@parkio/types';
import { useAuthStore } from '@/state/authStore';
import {
  gatewayErrorBody,
  installFakeGateway,
  type GatewayReply,
  type GatewayRoute,
} from '@/test/fakeGateway';
import { usersApi } from '../api';
import { adoptSession, signOut } from '../auth';
import {
  __resetSecureStoreCoordinatorForTests,
  __setSecureStoreBackendForTests,
  type SecureStoreBackend,
} from '../secureStore';
import { tokenStorage } from '../tokenStorage';

class MemoryBackend implements SecureStoreBackend {
  map = new Map<string, string>();
  failWrites = false;
  async getItemAsync(key: string) {
    return this.map.get(key) ?? null;
  }
  async setItemAsync(key: string, value: string) {
    if (this.failWrites) {
      throw new Error('keystore unavailable');
    }
    this.map.set(key, value);
  }
  async deleteItemAsync(key: string) {
    this.map.delete(key);
  }
}

const SESSION_KEY = 'parkio.session.v1';

function userOf(id: string) {
  return { id, email: `${id}@parkio.dev`, roles: ['USER'], status: 'ACTIVE', emailVerified: true };
}

function signInResponse(id: string): AuthResponse {
  return {
    accessToken: `access-${id}`,
    refreshToken: `refresh-${id}`,
    tokenType: 'Bearer',
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
    user: userOf(id),
  } as AuthResponse;
}

/** Lets pending promise callbacks and timers run until `condition` holds. */
async function until(condition: () => boolean) {
  for (let turn = 0; turn < 100 && !condition(); turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(condition()).toBe(true);
}

describe('a request and the session it was sent under (#786)', () => {
  let backend: MemoryBackend;
  let uninstall: () => void = () => undefined;

  function gateway(routes: Record<string, GatewayRoute>) {
    const installed = installFakeGateway(routes);
    uninstall = installed.uninstall;
    return installed.seen;
  }

  beforeEach(() => {
    backend = new MemoryBackend();
    __setSecureStoreBackendForTests(backend);
    __resetSecureStoreCoordinatorForTests();
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
  });

  afterEach(async () => {
    uninstall();
    await tokenStorage.clearDurable();
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  it('is not replayed under another account that signed in before its 401 arrived', async () => {
    await adoptSession(signInResponse('user-a'));
    let answerA: (reply: GatewayReply) => void = () => undefined;
    const seen = gateway({
      'PATCH /users/me': ({ authorization }) =>
        authorization === 'Bearer access-user-a'
          ? new Promise<GatewayReply>((resolve) => {
              answerA = resolve;
            })
          : { status: 200, data: { id: 'user-b', displayName: 'A' } },
      'POST /auth/logout': () => ({ status: 204 }),
      'POST /auth/refresh-token': () => ({
        status: 200,
        data: { accessToken: 'access-user-b-2', refreshToken: 'refresh-user-b-2', user: userOf('user-b') },
      }),
    });

    // A's change goes out under A's session, and its answer is slow.
    const saved = usersApi.updateMyProfile({ displayName: 'A' });
    await until(() => seen.length === 1);
    // Meanwhile A signs out on this phone, and B signs in.
    await signOut();
    await adoptSession(signInResponse('user-b'));
    // A's token is revoked by now.
    answerA({ status: 401, data: gatewayErrorBody('TOKEN_REVOKED') });

    await expect(saved).rejects.toBeInstanceOf(UnauthorizedError);
    // No refresh with B's token, and no replay of A's change under B.
    expect(seen.map(({ call, authorization }) => `${call} ${authorization ?? ''}`.trim())).toEqual([
      'PATCH /users/me Bearer access-user-a',
      'POST /auth/logout',
    ]);
    // B's session is untouched.
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().user?.id).toBe('user-b');
    expect(tokenStorage.getAccessToken()).toBe('access-user-b');
    expect(tokenStorage.getRefreshToken()).toBe('refresh-user-b');
  });

  it('is replayed after a refresh that only rotates the tokens, which keeps the session generation', async () => {
    await adoptSession(signInResponse('user-a'));
    const generation = useAuthStore.getState().sessionGeneration;
    const seen = gateway({
      'PATCH /users/me': ({ authorization }) =>
        authorization === 'Bearer access-user-a-2'
          ? { status: 200, data: { id: 'user-a', displayName: 'A' } }
          : { status: 401, data: gatewayErrorBody('INVALID_TOKEN') },
      'POST /auth/refresh-token': () => ({
        status: 200,
        data: { accessToken: 'access-user-a-2', refreshToken: 'refresh-user-a-2', user: userOf('user-a') },
      }),
    });

    await expect(usersApi.updateMyProfile({ displayName: 'A' })).resolves.toEqual({
      id: 'user-a',
      displayName: 'A',
    });

    expect(seen.map(({ call, authorization }) => `${call} ${authorization ?? ''}`.trim())).toEqual([
      'PATCH /users/me Bearer access-user-a',
      'POST /auth/refresh-token Bearer access-user-a',
      'PATCH /users/me Bearer access-user-a-2',
    ]);
    expect(useAuthStore.getState().sessionGeneration).toBe(generation);
    expect(useAuthStore.getState().user?.id).toBe('user-a');
  });

  // The refresh handler ends the session itself here, so it no longer relies on onAuthFailure,
  // which the api client now skips once the request's session has ended (#786).
  it('still ends the session, stored record included, when a refresh cannot store its rotated tokens', async () => {
    await adoptSession(signInResponse('user-a'));
    expect(backend.map.has(SESSION_KEY)).toBe(true);
    backend.failWrites = true;
    gateway({
      'PATCH /users/me': () => ({ status: 401, data: gatewayErrorBody('INVALID_TOKEN') }),
      'POST /auth/refresh-token': () => ({
        status: 200,
        data: { accessToken: 'access-user-a-2', refreshToken: 'refresh-user-a-2', user: userOf('user-a') },
      }),
    });

    await expect(usersApi.updateMyProfile({ displayName: 'A' })).rejects.toBeInstanceOf(UnauthorizedError);

    // The stored record's delete is not awaited.
    await until(() => !backend.map.has(SESSION_KEY));
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(tokenStorage.getAccessToken()).toBeNull();
    expect(tokenStorage.getRefreshToken()).toBeNull();
  });
});
