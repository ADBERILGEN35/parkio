/**
 * #672: session lifecycle through the real api-client interceptors and refresh handler. Only the
 * HTTP adapter is replaced, by a fake gateway.
 * - AUTH-06: only a definite 401 from the refresh endpoint signs the user out; a transient refresh
 *   failure keeps the session (memory and SecureStore), and the next call refreshes again.
 * - AUTH-19: a cold start whose restore fails transiently is pending, not signed out, and a retry
 *   restores it.
 */

import { NetworkError, RateLimitError, ServerError, UnauthorizedError } from '@parkio/api-client';
import { useAuthStore } from '@/state/authStore';
import {
  gatewayErrorBody,
  installFakeGateway,
  type GatewayReply,
  type GatewayRoute,
} from '@/test/fakeGateway';
import { usersApi } from '../api';
import { bootstrapSession, retrySessionRestore, signOut } from '../auth';
import * as appErrors from '../appErrors';
import * as productAnalytics from '../productAnalytics';
import {
  __resetSecureStoreCoordinatorForTests,
  __setSecureStoreBackendForTests,
  type SecureStoreBackend,
} from '../secureStore';
import { tokenStorage } from '../tokenStorage';

class MemoryBackend implements SecureStoreBackend {
  map = new Map<string, string>();
  /** How many of the next reads or writes fail, as a keystore error does. */
  failingGets = 0;
  failingSets = 0;
  deletedKeys: string[] = [];
  async getItemAsync(key: string) {
    if (this.failingGets > 0) {
      this.failingGets -= 1;
      throw new Error('keystore_unavailable');
    }
    return this.map.get(key) ?? null;
  }
  async setItemAsync(key: string, value: string) {
    if (this.failingSets > 0) {
      this.failingSets -= 1;
      throw new Error('keystore_unavailable');
    }
    this.map.set(key, value);
  }
  async deleteItemAsync(key: string) {
    this.deletedKeys.push(key);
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

const profile = { id: 'user-a', displayName: 'Ayşe', email: 'a@parkio.dev' };

/** A request that never got a response: what axios reports when the device is offline. */
function offline(): never {
  throw Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });
}

const rotated: GatewayReply = {
  status: 200,
  data: { accessToken: 'access-new', refreshToken: 'refresh-new', user },
};

/** Answers each refresh with the next reply in turn. */
function refreshAnswering(...replies: (() => GatewayReply)[]): GatewayRoute {
  let call = 0;
  return () => {
    const reply = replies[Math.min(call, replies.length - 1)];
    call += 1;
    return reply();
  };
}

const profileRoute: GatewayRoute = ({ authorization }) =>
  authorization === 'Bearer access-new'
    ? { status: 200, data: profile }
    : { status: 401, data: gatewayErrorBody('INVALID_TOKEN') };

describe('session lifecycle through the real api client (#672)', () => {
  let backend: MemoryBackend;
  let uninstall: () => void = () => undefined;

  function gateway(routes: Record<string, GatewayRoute>) {
    const installed = installFakeGateway(routes);
    uninstall = installed.uninstall;
    return installed.seen;
  }

  beforeEach(async () => {
    backend = new MemoryBackend();
    __setSecureStoreBackendForTests(backend);
    __resetSecureStoreCoordinatorForTests();
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
    await tokenStorage.persistSession({
      accessToken: 'access-old',
      refreshToken: 'refresh-live',
      userId: 'user-a',
    });
  });

  afterEach(() => {
    uninstall();
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  function expectSessionKept() {
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(tokenStorage.getAccessToken()).toBe('access-old');
    expect(tokenStorage.getRefreshToken()).toBe('refresh-live');
    expect(backend.map.has(SESSION_KEY)).toBe(true);
  }

  function expectSignedOut() {
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(tokenStorage.getAccessToken()).toBeNull();
    expect(tokenStorage.getRefreshToken()).toBeNull();
    expect(backend.map.has(SESSION_KEY)).toBe(false);
  }

  describe('a refresh after a 401 mid-session (AUTH-06)', () => {
    beforeEach(() => {
      useAuthStore.getState().setSession(user);
    });

    it.each([
      ['a 5xx', () => ({ status: 503, data: gatewayErrorBody('SERVICE_UNAVAILABLE') }), ServerError],
      ['a 429', () => ({ status: 429, data: gatewayErrorBody('RATE_LIMITED') }), RateLimitError],
      ['an offline network', offline, NetworkError],
    ])('keeps the session when it fails with %s, and the next call refreshes again', async (_label, failure, errorType) => {
      const seen = gateway({
        'GET /users/me': profileRoute,
        'POST /auth/refresh-token': refreshAnswering(failure, () => rotated),
      });

      await expect(usersApi.getMyProfile()).rejects.toBeInstanceOf(errorType);
      expectSessionKept();

      await expect(usersApi.getMyProfile()).resolves.toEqual(profile);
      expect(seen.filter(({ call }) => call === 'POST /auth/refresh-token')).toHaveLength(2);
      expect(tokenStorage.getRefreshToken()).toBe('refresh-new');
      expect(useAuthStore.getState().status).toBe('authenticated');
    });

    // From the review of #697: the server has already rotated the token it was sent, so keeping
    // it would replay a spent token on the next refresh, trip reuse detection and revoke every
    // session of the user. The session ends here instead, without a second refresh.
    it('ends the session, without replaying the spent token, when a refresh returns no rotated tokens', async () => {
      const seen = gateway({
        'GET /users/me': profileRoute,
        'POST /auth/refresh-token': () => ({ status: 200, data: { accessToken: 'access-new', user } }),
      });

      await expect(usersApi.getMyProfile()).rejects.toBeInstanceOf(UnauthorizedError);
      await Promise.resolve();
      expectSignedOut();

      await expect(usersApi.getMyProfile()).rejects.toBeInstanceOf(UnauthorizedError);
      expect(seen.filter(({ call }) => call === 'POST /auth/refresh-token')).toHaveLength(1);
    });

    it('signs out on a definite 401 from the refresh endpoint', async () => {
      gateway({
        'GET /users/me': profileRoute,
        'POST /auth/refresh-token': () => ({
          status: 401,
          data: gatewayErrorBody('INVALID_REFRESH_TOKEN'),
        }),
      });

      await expect(usersApi.getMyProfile()).rejects.toBeInstanceOf(UnauthorizedError);
      // The SecureStore delete is not awaited by the 401 path.
      await Promise.resolve();
      expectSignedOut();
      // Sign-in then says that the session ended.
      expect(useAuthStore.getState().sessionEndReason).toBe('expired');
    });
  });

  describe("the user's own sign-out", () => {
    beforeEach(() => {
      useAuthStore.getState().setSession(user);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it.each([[false], [true]])(
      'says nothing about an ended session when a request is refused during it (all devices: %p)',
      async (allDevices) => {
        gateway({
          'GET /users/me': () => ({ status: 401, data: gatewayErrorBody('INVALID_TOKEN') }),
          'POST /auth/logout': () => ({ status: 204, data: undefined }),
          'POST /auth/logout-all': () => ({ status: 204, data: undefined }),
        });
        // A screen's request in the window where the tokens are cleared but the status is not yet.
        jest
          .spyOn(productAnalytics, 'resetProductAnalyticsIdentity')
          .mockImplementation(async () => {
            await usersApi.getMyProfile().catch(() => undefined);
          });

        const clearedErrors = jest.spyOn(appErrors, 'clearAppErrors');

        await signOut({ allDevices });

        expect(clearedErrors).toHaveBeenCalled();

        expect(useAuthStore.getState().status).toBe('anonymous');
        expect(useAuthStore.getState().sessionEndReason).toBeNull();
      },
    );
  });

  describe('a cold start (AUTH-19)', () => {
    beforeEach(() => {
      useAuthStore.setState({ status: 'bootstrapping', user: null });
    });

    it('is pending, not signed out, when the restore fails transiently, and a retry restores it', async () => {
      gateway({ 'POST /auth/refresh-token': refreshAnswering(offline, () => rotated) });

      await bootstrapSession();

      expect(useAuthStore.getState().status).toBe('restorePending');
      expect(tokenStorage.getRefreshToken()).toBe('refresh-live');
      expect(backend.map.has(SESSION_KEY)).toBe(true);

      await retrySessionRestore();

      expect(useAuthStore.getState().status).toBe('authenticated');
      expect(useAuthStore.getState().user).toEqual(user);
      expect(tokenStorage.getRefreshToken()).toBe('refresh-new');
    });

    // MB-13: a network that takes the request and then hangs (a garage, a lift).
    describe('whose refresh gets no answer', () => {
      let answers: ((reply: GatewayReply) => void)[];

      beforeEach(() => {
        jest.useFakeTimers();
        answers = [];
      });

      afterEach(() => {
        // One still out would hold up the refresh of the next test.
        for (const answer of answers) answer({ status: 503, data: gatewayErrorBody('SERVICE_UNAVAILABLE') });
        jest.useRealTimers();
      });

      const silent: GatewayRoute = () =>
        new Promise((resolve) => {
          answers.push(resolve);
        });

      it('leaves the start picture after five seconds, and opens when the answer comes', async () => {
        const seen = gateway({ 'POST /auth/refresh-token': silent });

        const start = bootstrapSession();
        await jest.advanceTimersByTimeAsync(4_900);
        expect(useAuthStore.getState().status).toBe('bootstrapping');
        await jest.advanceTimersByTimeAsync(200);
        expect(useAuthStore.getState().status).toBe('restorePending');

        answers[0](rotated);
        await start;

        expect(useAuthStore.getState().status).toBe('authenticated');
        expect(tokenStorage.getRefreshToken()).toBe('refresh-new');
        expect(seen).toHaveLength(1);
      });

      it('says that the session ended when the late answer refuses it', async () => {
        gateway({ 'POST /auth/refresh-token': silent });
        const start = bootstrapSession();
        await jest.advanceTimersByTimeAsync(5_100);

        answers[0]({ status: 401, data: gatewayErrorBody('INVALID_REFRESH_TOKEN') });
        await start;

        expectSignedOut();
        expect(useAuthStore.getState().sessionEndReason).toBe('expired');
      });

      it('sends "try again" once the hanging request has failed, never beside it', async () => {
        const seen = gateway({ 'POST /auth/refresh-token': silent });
        const start = bootstrapSession();
        await jest.advanceTimersByTimeAsync(5_100);

        const retry = retrySessionRestore();
        await jest.advanceTimersByTimeAsync(1_000);
        expect(seen).toHaveLength(1);

        answers[0]({ status: 503, data: gatewayErrorBody('SERVICE_UNAVAILABLE') });
        await start;
        await jest.advanceTimersByTimeAsync(0);
        expect(seen).toHaveLength(2);
        answers[1](rotated);
        await retry;

        expect(useAuthStore.getState().status).toBe('authenticated');
      });

      it('stays signed out when the person signs out on the waiting page and the answer comes late', async () => {
        gateway({
          'POST /auth/refresh-token': silent,
          'POST /auth/logout': () => ({ status: 204 }),
        });
        const start = bootstrapSession();
        await jest.advanceTimersByTimeAsync(5_100);

        await signOut();
        answers[0](rotated);
        await start;

        expect(useAuthStore.getState().status).toBe('anonymous');
        expect(tokenStorage.getRefreshToken()).toBeNull();
        expect(backend.map.has(SESSION_KEY)).toBe(false);
      });
    });

    it('stays pending while the retries keep failing', async () => {
      gateway({
        'POST /auth/refresh-token': () => ({ status: 503, data: gatewayErrorBody('SERVICE_UNAVAILABLE') }),
      });

      await bootstrapSession();
      await retrySessionRestore();

      expect(useAuthStore.getState().status).toBe('restorePending');
      expect(tokenStorage.getRefreshToken()).toBe('refresh-live');
      expect(backend.map.has(SESSION_KEY)).toBe(true);
    });

    it('signs out when a retry gets a definite 401', async () => {
      gateway({
        'POST /auth/refresh-token': refreshAnswering(offline, () => ({
          status: 401,
          data: gatewayErrorBody('INVALID_REFRESH_TOKEN'),
        })),
      });

      await bootstrapSession();
      await retrySessionRestore();
      await Promise.resolve();

      expectSignedOut();
    });

    it('collapses overlapping retries into one refresh', async () => {
      const seen = gateway({ 'POST /auth/refresh-token': refreshAnswering(offline, () => rotated) });
      await bootstrapSession();

      await Promise.all([retrySessionRestore(), retrySessionRestore()]);

      expect(seen.filter(({ call }) => call === 'POST /auth/refresh-token')).toHaveLength(2);
      expect(useAuthStore.getState().status).toBe('authenticated');
    });

    it('restores the session when one keystore read fails, without deleting the record', async () => {
      gateway({ 'POST /auth/refresh-token': () => rotated });
      backend.failingGets = 1;
      backend.deletedKeys = [];

      await bootstrapSession();

      expect(useAuthStore.getState().status).toBe('authenticated');
      expect(tokenStorage.getRefreshToken()).toBe('refresh-new');
      expect(backend.deletedKeys).not.toContain(SESSION_KEY);
    });

    it('is pending, with the record kept, while the keystore cannot be read, and a retry restores it', async () => {
      const seen = gateway({ 'POST /auth/refresh-token': () => rotated });
      backend.failingGets = 10;
      backend.deletedKeys = [];

      await bootstrapSession();

      expect(useAuthStore.getState().status).toBe('restorePending');
      expect(backend.map.has(SESSION_KEY)).toBe(true);
      expect(backend.deletedKeys).not.toContain(SESSION_KEY);
      expect(seen).toHaveLength(0);

      backend.failingGets = 0;
      await retrySessionRestore();

      expect(useAuthStore.getState().status).toBe('authenticated');
      expect(tokenStorage.getRefreshToken()).toBe('refresh-new');
    });

    it('signs out when a retry finds no stored session after all', async () => {
      gateway({ 'POST /auth/refresh-token': () => rotated });
      backend.failingGets = 10;
      await bootstrapSession();
      expect(useAuthStore.getState().status).toBe('restorePending');

      backend.failingGets = 0;
      backend.map.clear();
      await retrySessionRestore();

      expect(useAuthStore.getState().status).toBe('anonymous');
    });

    it('keeps the rotated session when one keystore write fails', async () => {
      const seen = gateway({ 'POST /auth/refresh-token': () => rotated });
      backend.failingSets = 1;

      await bootstrapSession();

      expect(useAuthStore.getState().status).toBe('authenticated');
      expect(tokenStorage.getRefreshToken()).toBe('refresh-new');
      expect(JSON.parse(backend.map.get(SESSION_KEY) as string).refreshToken).toBe('refresh-new');
      expect(seen).toHaveLength(1);
    });

    it('does nothing once the session is no longer pending', async () => {
      const seen = gateway({ 'POST /auth/refresh-token': () => rotated });
      await bootstrapSession();
      expect(useAuthStore.getState().status).toBe('authenticated');

      await retrySessionRestore();

      expect(seen).toHaveLength(1);
    });
  });
});
