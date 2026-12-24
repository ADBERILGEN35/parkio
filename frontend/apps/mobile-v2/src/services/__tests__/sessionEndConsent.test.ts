/**
 * D-G6 on every way the server ends a session: through the real api client and refresh handler
 * (only the HTTP adapter is a fake gateway), each place in services/api.ts that ends the session,
 * and an account the server reports as not active, resets the analytics identity and consent.
 * The end of the session also takes the place that the driver just left out of memory.
 */

import type { AuthResponse } from '@parkio/types';
import { watchAccountLeaves } from '@/features/auth/perUserState';
import { usePlaceJustLeftStore } from '@/features/share/placeJustLeftStore';
import { useAuthStore } from '@/state/authStore';
import { gatewayErrorBody, installFakeGateway, type GatewayRoute } from '@/test/fakeGateway';
import { usersApi } from '../api';
import { adoptSession } from '../auth';
import {
  getProductAnalyticsConsent,
  resetProductAnalyticsForTests,
  setProductAnalyticsConsent,
} from '../productAnalytics';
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
    if (this.failWrites) throw new Error('keystore unavailable');
    this.map.set(key, value);
  }
  async deleteItemAsync(key: string) {
    this.map.delete(key);
  }
}

function userOf(id: string) {
  return { id, email: `${id}@parkio.test`, roles: ['USER'], status: 'ACTIVE', emailVerified: true };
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

async function until(condition: () => boolean) {
  for (let turn = 0; turn < 100 && !condition(); turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(condition()).toBe(true);
}

let backend: MemoryBackend;
let uninstall: () => void = () => undefined;

function gateway(routes: Record<string, GatewayRoute>) {
  uninstall = installFakeGateway(routes).uninstall;
}

/** A's request is refused with 401, so the refresh handler runs; `refresh` answers it. */
function expiredAccessWith(refresh: GatewayRoute) {
  gateway({
    'PATCH /users/me': () => ({ status: 401, data: gatewayErrorBody('TOKEN_EXPIRED') }),
    'POST /auth/refresh-token': refresh,
    'POST /auth/logout': () => ({ status: 204 }),
  });
}

async function signedInWithConsent() {
  await adoptSession(signInResponse('user-a'));
  await setProductAnalyticsConsent('granted');
  expect(getProductAnalyticsConsent()).toBe('granted');
}

beforeAll(() => {
  // The root layout does this once at start-up.
  watchAccountLeaves();
});

beforeEach(() => {
  backend = new MemoryBackend();
  __setSecureStoreBackendForTests(backend);
  __resetSecureStoreCoordinatorForTests();
  useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
  resetProductAnalyticsForTests();
});

afterEach(async () => {
  uninstall();
  backend.failWrites = false;
  await tokenStorage.clearDurable();
  __setSecureStoreBackendForTests(null);
  __resetSecureStoreCoordinatorForTests();
});

describe('analytics consent when the server ends the session', () => {
  it('resets when the refresh token is revoked (refresh answers 401)', async () => {
    await signedInWithConsent();
    usePlaceJustLeftStore.getState().offer({ latitude: 38.42, longitude: 27.13 }, Date.now());
    expiredAccessWith(() => ({ status: 401, data: gatewayErrorBody('TOKEN_REVOKED') }));

    await usersApi.updateMyProfile({ displayName: 'A' }).catch(() => undefined);

    await until(() => useAuthStore.getState().status === 'anonymous');
    await until(() => getProductAnalyticsConsent() === 'unset');
    expect(usePlaceJustLeftStore.getState().place).toBeNull();
  });

  it('resets when the refresh answers without tokens', async () => {
    await signedInWithConsent();
    expiredAccessWith(() => ({ status: 200, data: { user: userOf('user-a') } }));

    await usersApi.updateMyProfile({ displayName: 'A' }).catch(() => undefined);

    await until(() => useAuthStore.getState().status === 'anonymous');
    await until(() => getProductAnalyticsConsent() === 'unset');
  });

  it('resets when the rotated tokens cannot be stored', async () => {
    await signedInWithConsent();
    expiredAccessWith(() => {
      backend.failWrites = true;
      return {
        status: 200,
        data: { accessToken: 'access-a-2', refreshToken: 'refresh-a-2', user: userOf('user-a') },
      };
    });

    await usersApi.updateMyProfile({ displayName: 'A' }).catch(() => undefined);

    await until(() => useAuthStore.getState().status === 'anonymous');
    await until(() => getProductAnalyticsConsent() === 'unset');
  });

  it('resets when there is no refresh token left (the api client ends the session)', async () => {
    await signedInWithConsent();
    tokenStorage.setTokens({ accessToken: 'access-user-a', refreshToken: '' });
    expiredAccessWith(() => ({ status: 500 }));

    await usersApi.updateMyProfile({ displayName: 'A' }).catch(() => undefined);

    await until(() => useAuthStore.getState().status === 'anonymous');
    await until(() => getProductAnalyticsConsent() === 'unset');
  });

  it('resets when the server reports the account as not active', async () => {
    await signedInWithConsent();
    gateway({
      'PATCH /users/me': () => ({ status: 403, data: gatewayErrorBody('ACCOUNT_NOT_ACTIVE') }),
    });

    await usersApi.updateMyProfile({ displayName: 'A' }).catch(() => undefined);

    await until(() => useAuthStore.getState().status === 'suspended');
    await until(() => getProductAnalyticsConsent() === 'unset');
  });
});
