/**
 * What one person leaves on a shared phone that the next person must not see or inherit:
 * delivered notifications in the tray, and the analytics consent the first person gave.
 */

import type { AuthResponse } from '@parkio/types';
import { claimPerUserState, watchAccountLeaves } from '@/features/auth/perUserState';
import { useAuthStore } from '@/state/authStore';
import { adoptSession, signOut } from '../auth';
import { removeJson } from '../jsonStore';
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

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockDismissAll = jest.fn(async () => undefined);

jest.mock('../api', () => ({
  authApi: {
    logout: jest.fn(async () => undefined),
    logoutAll: jest.fn(async () => undefined),
    refresh: jest.fn(),
  },
  notificationsApi: {
    registerDeviceToken: jest.fn(),
    deactivateDeviceToken: jest.fn(),
  },
}));

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  AndroidImportance: { DEFAULT: 3 },
  dismissAllNotificationsAsync: () => mockDismissAll(),
}));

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

function signInResponse(id: string): AuthResponse {
  return {
    accessToken: `access-${id}`,
    refreshToken: `refresh-${id}`,
    tokenType: 'Bearer',
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
    user: { id, email: `${id}@parkio.test`, roles: ['USER'], status: 'ACTIVE', emailVerified: true },
  } as AuthResponse;
}

describe('per-user privacy state on a shared phone', () => {
  beforeAll(() => {
    // The root layout does this once at start-up.
    watchAccountLeaves();
  });

  beforeEach(async () => {
    __setSecureStoreBackendForTests(new MemoryBackend());
    __resetSecureStoreCoordinatorForTests();
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
    await removeJson('per-user-owner');
    resetProductAnalyticsForTests();
    mockDismissAll.mockClear();
  });

  afterEach(() => {
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  it('dismisses the delivered notifications when the user signs out', async () => {
    await adoptSession(signInResponse('user-a'));
    mockDismissAll.mockClear();

    await signOut();

    expect(mockDismissAll).toHaveBeenCalled();
  });

  it('dismisses them when the server ends the session', async () => {
    await adoptSession(signInResponse('user-a'));
    mockDismissAll.mockClear();

    useAuthStore.getState().clearSession('expired');

    expect(mockDismissAll).toHaveBeenCalledTimes(1);
  });

  it('dismisses them when another account takes over the phone', async () => {
    await claimPerUserState('user-a');
    mockDismissAll.mockClear();

    await claimPerUserState('user-b');

    expect(mockDismissAll).toHaveBeenCalled();
  });

  it('resets the analytics consent at sign-out', async () => {
    await adoptSession(signInResponse('user-a'));
    await setProductAnalyticsConsent('granted');

    await signOut();

    expect(getProductAnalyticsConsent()).toBe('unset');
  });

  it('resets it when another account signs in after a session the server ended', async () => {
    await claimPerUserState('user-a');
    await setProductAnalyticsConsent('granted');

    await claimPerUserState('user-b');

    expect(getProductAnalyticsConsent()).toBe('unset');
  });

  it('resets it when the server ends the session', async () => {
    await adoptSession(signInResponse('user-a'));
    await setProductAnalyticsConsent('granted');

    useAuthStore.getState().clearSession('expired');

    await waitFor(() => getProductAnalyticsConsent() === 'unset');
  });

  it('resets it when the account is suspended', async () => {
    await adoptSession(signInResponse('user-a'));
    await setProductAnalyticsConsent('granted');

    useAuthStore.getState().markSuspended();

    await waitFor(() => getProductAnalyticsConsent() === 'unset');
  });

  it("keeps the choice when the same person's session is restored", async () => {
    await claimPerUserState('user-a');
    await setProductAnalyticsConsent('denied');

    await claimPerUserState('user-a');

    expect(getProductAnalyticsConsent()).toBe('denied');
  });
});

/** Lets pending promise callbacks run until `condition` holds. */
async function waitFor(condition: () => boolean) {
  for (let turn = 0; turn < 50 && !condition(); turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(condition()).toBe(true);
}
