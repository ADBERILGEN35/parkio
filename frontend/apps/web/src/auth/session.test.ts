import {
  AccountNotVerifiedError,
  ForbiddenError,
  NetworkError,
  RateLimitError,
  ServerError,
  setRefreshHandler,
  TimeoutError,
  toParkioError,
  UnauthorizedError,
  type AuthApi,
} from '@parkio/api-client';
import type { AuthResponse, LogoutOutcome, User } from '@parkio/types';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createAuthStore, type AuthStore } from './auth-store';
import type { CrossTabSessionSync } from './crossTabSync';
import {
  PENDING_PROFILE_MAX_AGE_MS,
  getPendingProfile,
  getPendingProfileFor,
  setPendingProfile,
} from './pendingProfile';
import { createAuthSession, type AuthSession } from './session';

const user: User = {
  id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
  email: 'tester@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};

const replacementUser: User = {
  id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
  email: 'replacement@parkio.dev',
  status: 'ACTIVE',
  roles: ['ADMIN'],
};

function authResponse(accessToken = 'fresh-token'): AuthResponse {
  return {
    accessToken,
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2026-07-23T12:00:00Z',
    refreshTokenExpiresAt: '2026-08-23T12:00:00Z',
    user,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function errorBody(code: string) {
  return {
    code,
    message: code,
    traceId: 'trace-auth-session',
    timestamp: '2026-07-23T10:00:00Z',
  };
}

class FakeCrossTabSync implements CrossTabSessionSync {
  readonly broadcastSessionDestruction = vi.fn();
  readonly dispose = vi.fn();
  private readonly listeners = new Set<() => void>();

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emitRemoteDestruction() {
    this.listeners.forEach((listener) => listener());
  }
}

let authStore: AuthStore;
let authApi: Pick<AuthApi, 'csrf' | 'logout' | 'refresh'>;
let crossTab: FakeCrossTabSync;
let authSession: AuthSession;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  authStore = createAuthStore();
  authApi = {
    csrf: vi.fn(async () => 'csrf-test-value'),
    logout: vi.fn(async () => ({ revoked: true })),
    refresh: vi.fn(async () => authResponse()),
  };
  crossTab = new FakeCrossTabSync();
  authSession = createAuthSession({ authApi, authStore, crossTabSync: crossTab });
  setRefreshHandler(authSession.refreshThroughSdk);
});

afterEach(() => {
  authSession.dispose();
  setRefreshHandler(null);
  vi.restoreAllMocks();
});

/**
 * #688: the pending registration profile lives in localStorage, so it must not outlive its expiry on
 * a browser where nobody signs in again, for example after the account was verified on a phone.
 */
describe('pending registration profile on every page load', () => {
  it.each(['public', 'public-restore', 'protected'] as const)('drops an expired record on a %s entry', async (entry) => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(new Error('no session'));
    localStorage.setItem(
      'parkio.pendingProfile',
      JSON.stringify({
        ownerUserId: user.id,
        displayName: 'New Driver',
        savedAt: Date.now() - PENDING_PROFILE_MAX_AGE_MS - 1,
      }),
    );

    await authSession.bootstrap(entry);

    expect(localStorage.getItem('parkio.pendingProfile')).toBeNull();
  });

  it('keeps a current record for its owner', async () => {
    setPendingProfile({ displayName: 'New Driver' }, user.id);

    await authSession.bootstrap('public');

    expect(getPendingProfileFor(user.id)?.displayName).toBe('New Driver');
  });

  it("removes the record an earlier build kept in this tab's sessionStorage", async () => {
    sessionStorage.setItem(
      'parkio.pendingProfile',
      JSON.stringify({ ownerUserId: user.id, displayName: 'New Driver' }),
    );

    await authSession.bootstrap('public');

    expect(sessionStorage.getItem('parkio.pendingProfile')).toBeNull();
  });
});

describe('deterministic authentication bootstrap', () => {
  it('settles public authentication entry as anonymous without restoration', async () => {
    await expect(authSession.bootstrap('public')).resolves.toBe('anonymous');

    expect(authApi.refresh).not.toHaveBeenCalled();
    expect(authStore.getState().lifecycle).toBe('anonymous');
  });

  // #811: public Explore and the missing-page route restore the session in place.
  it('restores a public-restore entry through the SDK', async () => {
    await expect(authSession.bootstrap('public-restore')).resolves.toBe('authenticated');

    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    expect(authStore.getState().accessToken).toBe('fresh-token');
  });

  it('settles a public-restore entry as anonymous when there is no session', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(
      new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')),
    );

    await expect(authSession.bootstrap('public-restore')).resolves.toBe('anonymous');

    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    expect(authStore.getState().bootstrapPending).toBe(false);
  });

  it('settles protected entry as anonymous when SDK restoration fails', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(
      new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')),
    );

    await expect(authSession.bootstrap('protected')).resolves.toBe('anonymous');

    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    expect(authStore.getState().lifecycle).toBe('anonymous');
    expect(crossTab.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
  });

  it('settles a successful protected bootstrap as authenticated', async () => {
    await expect(authSession.bootstrap('protected')).resolves.toBe('authenticated');

    expect(authStore.getState().identity.state).toBe('authenticated');
    expect(authStore.getState().accessToken).toBe('fresh-token');
  });

  it('settles restoration with pending profile data as provisioning', async () => {
    setPendingProfile({ displayName: 'New Driver' }, user.id);

    await expect(authSession.bootstrap('protected')).resolves.toBe('provisioning');

    expect(authStore.getState().provisioning).toBe(true);
    expect(authStore.getState().identity.state).toBe('provisioning');
  });

  it('discards pending profile data owned by another account when restoring a session', async () => {
    // e.g. another tab signed in as a different account; this tab restores that cookie session.
    setPendingProfile({ displayName: 'New Driver' }, replacementUser.id);

    await expect(authSession.bootstrap('protected')).resolves.toBe('authenticated');

    expect(authStore.getState().provisioning).toBe(false);
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem('parkio.pendingProfile')).toBeNull();
  });

  // The refresh endpoint answers a suspended account with auth-service's 403 USER_NOT_ACTIVE (#670).
  it('settles USER_NOT_ACTIVE as account-restricted', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(
      toParkioError(403, errorBody('USER_NOT_ACTIVE')),
    );

    await expect(authSession.bootstrap('protected')).resolves.toBe('account-restricted');

    expect(authStore.getState().restriction).toBe('ACCOUNT_NOT_ACTIVE');
    expect(authStore.getState().suspended).toBe(true);
    expect(crossTab.broadcastSessionDestruction).not.toHaveBeenCalled();
  });

  it('settles ACCOUNT_NOT_VERIFIED distinctly as account-restricted', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(
      new AccountNotVerifiedError(errorBody('ACCOUNT_NOT_VERIFIED')),
    );

    await expect(authSession.bootstrap('protected')).resolves.toBe('account-restricted');

    expect(authStore.getState().restriction).toBe('ACCOUNT_NOT_VERIFIED');
    expect(authStore.getState().suspended).toBe(false);
  });

  it('shares overlapping bootstrap calls through the SDK coordinator', async () => {
    let release: (response: AuthResponse) => void = () => {};
    vi.mocked(authApi.refresh).mockImplementationOnce(
      () =>
        new Promise<AuthResponse>((resolve) => {
          release = resolve;
        }),
    );

    const first = authSession.bootstrap('protected');
    const second = authSession.bootstrap('protected');
    release(authResponse('shared-token'));

    await expect(Promise.all([first, second])).resolves.toEqual([
      'authenticated',
      'authenticated',
    ]);
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });
});

/**
 * #720: at cold start only the HttpOnly refresh cookie can restore the session. A transient failure
 * (offline, timeout, 5xx, 429) leaves it valid, so the restore waits and retries instead of
 * sending the visitor to sign-in. Only a definite 401 ends the session.
 */
describe('a cold-start restore that fails transiently', () => {
  const unavailable = () => new ServerError(503, errorBody('SERVICE_UNAVAILABLE'));

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Nothing is left to retry: however long the page stays open, nothing refreshes again. */
  async function expectNoMoreAttempts() {
    const attempts = vi.mocked(authApi.refresh).mock.calls.length;
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(authApi.refresh).toHaveBeenCalledTimes(attempts);
  }

  it.each([
    ['a 5xx', unavailable],
    ['a 429', () => new RateLimitError(errorBody('RATE_LIMITED'))],
    ['a timeout', () => new TimeoutError('Request timed out.', { timeoutMs: 30_000 })],
    ['an offline network', () => new NetworkError('Network Error')],
  ])('waits for the session instead of signing out after %s', async (_label, transient) => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(transient());

    await expect(authSession.bootstrap('protected')).resolves.toBe('bootstrapping');

    expect(authStore.getState()).toMatchObject({
      lifecycle: 'bootstrapping',
      bootstrapPending: true,
      restorePending: true,
    });
    expect(crossTab.broadcastSessionDestruction).not.toHaveBeenCalled();
  });

  // The SDK marks these as not retryable: a retry would only repeat them.
  it.each([
    ['a 404', () => Promise.reject(toParkioError(404, errorBody('NOT_FOUND')))],
    ['a 400', () => Promise.reject(toParkioError(400, errorBody('VALIDATION_ERROR')))],
    [
      'a response without an access token',
      async () => ({ ...authResponse(), accessToken: '' }) as AuthResponse,
    ],
  ])('settles as before after %s, which a retry cannot fix', async (_label, failure) => {
    vi.mocked(authApi.refresh).mockImplementationOnce(failure);

    await expect(authSession.bootstrap('protected')).resolves.toBe('anonymous');

    expect(authStore.getState()).toMatchObject({ bootstrapPending: false, restorePending: false });
    await expectNoMoreAttempts();
  });

  // From the review of #727: a restore that hangs until the request times out shows the waiting
  // state, with its retry and sign-out, instead of the bare loading skeleton.
  it('shows the waiting state when the restore takes longer than 5 seconds', async () => {
    const response = deferred<AuthResponse>();
    vi.mocked(authApi.refresh).mockReturnValueOnce(response.promise);
    const restoring = authSession.bootstrap('protected');

    try {
      await vi.advanceTimersByTimeAsync(4_999);
      expect(authStore.getState().restorePending).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(authStore.getState()).toMatchObject({ lifecycle: 'bootstrapping', restorePending: true });
    } finally {
      // The SDK's refresh is shared by the whole test file: never leave it pending.
      response.resolve(authResponse());
    }
    await expect(restoring).resolves.toBe('authenticated');
    expect(authStore.getState().restorePending).toBe(false);
    await expectNoMoreAttempts();
  });

  it('retries with backoff until the server answers, then restores the session', async () => {
    vi.mocked(authApi.refresh)
      .mockRejectedValueOnce(unavailable())
      .mockRejectedValueOnce(unavailable());
    await authSession.bootstrap('protected');

    await vi.advanceTimersByTimeAsync(1_999);
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(authApi.refresh).toHaveBeenCalledTimes(2);
    expect(authStore.getState().restorePending).toBe(true);

    // The wait doubles after each failure.
    await vi.advanceTimersByTimeAsync(3_999);
    expect(authApi.refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(authApi.refresh).toHaveBeenCalledTimes(3);

    expect(authStore.getState()).toMatchObject({
      lifecycle: 'authenticated',
      accessToken: 'fresh-token',
      bootstrapPending: false,
      restorePending: false,
    });
    await expectNoMoreAttempts();
  });

  it('waits at most 30 seconds between retries', async () => {
    vi.mocked(authApi.refresh).mockRejectedValue(unavailable());
    await authSession.bootstrap('protected');

    for (const wait of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
      const attempts = vi.mocked(authApi.refresh).mock.calls.length;
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(authApi.refresh).toHaveBeenCalledTimes(attempts);
      await vi.advanceTimersByTimeAsync(1);
      expect(authApi.refresh).toHaveBeenCalledTimes(attempts + 1);
    }
    expect(authStore.getState().lifecycle).toBe('bootstrapping');
  });

  // From the review of #844: a public page restores for anonymous visitors too, and every refresh
  // spends the per-IP auth budget that sign-in and registration share. So an open public Explore or
  // missing-page tab must not refresh every 30 s for as long as an outage or a 429 lasts.
  describe('on a public-restore entry', () => {
    it('retries three times with backoff, then settles signed out', async () => {
      vi.mocked(authApi.refresh).mockRejectedValue(unavailable());

      await expect(authSession.bootstrap('public-restore')).resolves.toBe('bootstrapping');
      expect(authStore.getState().restorePending).toBe(true);

      for (const wait of [2_000, 4_000, 8_000]) {
        const attempts = vi.mocked(authApi.refresh).mock.calls.length;
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(authApi.refresh).toHaveBeenCalledTimes(attempts);
        await vi.advanceTimersByTimeAsync(1);
        expect(authApi.refresh).toHaveBeenCalledTimes(attempts + 1);
      }

      expect(authApi.refresh).toHaveBeenCalledTimes(4);
      expect(authStore.getState()).toMatchObject({
        lifecycle: 'anonymous',
        bootstrapPending: false,
        restorePending: false,
      });
      // Settling is not a sign-out: the other tabs keep their sessions.
      expect(crossTab.broadcastSessionDestruction).not.toHaveBeenCalled();
      await expectNoMoreAttempts();
    });

    it('restores the session when a retry gets through', async () => {
      vi.mocked(authApi.refresh)
        .mockRejectedValueOnce(unavailable())
        .mockRejectedValueOnce(new RateLimitError(errorBody('RATE_LIMITED')));
      await authSession.bootstrap('public-restore');

      await vi.advanceTimersByTimeAsync(2_000 + 4_000);

      expect(authApi.refresh).toHaveBeenCalledTimes(3);
      expect(authStore.getState()).toMatchObject({
        lifecycle: 'authenticated',
        accessToken: 'fresh-token',
        restorePending: false,
      });
      await expectNoMoreAttempts();
    });

    it('counts the retries the browser coming back online starts', async () => {
      vi.mocked(authApi.refresh).mockRejectedValue(new NetworkError('Network Error'));
      await authSession.bootstrap('public-restore');

      for (let online = 0; online < 3; online += 1) {
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(0);
      }

      expect(authApi.refresh).toHaveBeenCalledTimes(4);
      expect(authStore.getState().lifecycle).toBe('anonymous');
      await expectNoMoreAttempts();
    });
  });

  it('signs out only on a definite 401', async () => {
    vi.mocked(authApi.refresh)
      .mockRejectedValueOnce(unavailable())
      .mockRejectedValueOnce(new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')));
    await authSession.bootstrap('protected');
    expect(authStore.getState().lifecycle).toBe('bootstrapping');

    await vi.advanceTimersByTimeAsync(2_000);

    expect(authStore.getState()).toMatchObject({
      lifecycle: 'anonymous',
      bootstrapPending: false,
      restorePending: false,
    });
    expect(crossTab.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
    await expectNoMoreAttempts();
  });

  it('retries at once when the browser is back online', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(new NetworkError('Network Error'));
    await authSession.bootstrap('protected');

    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);

    expect(authApi.refresh).toHaveBeenCalledTimes(2);
    expect(authStore.getState().lifecycle).toBe('authenticated');
    await expectNoMoreAttempts();
  });

  it('retries at once on request, sharing an attempt already in flight', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(unavailable());
    await authSession.bootstrap('protected');

    await expect(
      Promise.all([authSession.retryRestore(), authSession.retryRestore()]),
    ).resolves.toEqual(['authenticated', 'authenticated']);

    expect(authApi.refresh).toHaveBeenCalledTimes(2);
    await expectNoMoreAttempts();
  });

  it('does not refresh on request when no restore is waiting', async () => {
    authStore.getState().setSession('access', user);

    await expect(authSession.retryRestore()).resolves.toBe('authenticated');

    expect(authApi.refresh).not.toHaveBeenCalled();
  });

  it('stops retrying when another tab signs out', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(unavailable());
    await authSession.bootstrap('protected');

    crossTab.emitRemoteDestruction();

    expect(authStore.getState()).toMatchObject({ lifecycle: 'anonymous', restorePending: false });
    expect(vi.getTimerCount()).toBe(0);
    await expectNoMoreAttempts();
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    expect(crossTab.broadcastSessionDestruction).not.toHaveBeenCalled();
  });

  // The sticky sign-out from #697: a sign-out the server has not confirmed is never undone.
  it('never restores a session the user signed out of while it waited', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(unavailable());
    await authSession.bootstrap('protected');
    vi.mocked(authApi.logout).mockRejectedValueOnce(new NetworkError('Network Error'));

    await expect(authSession.logout()).resolves.toEqual({ backendSucceeded: false });

    expect(authStore.getState()).toMatchObject({ lifecycle: 'anonymous', restorePending: false });
    expect(crossTab.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
    await expectNoMoreAttempts();
    expect(authApi.refresh).toHaveBeenCalledTimes(1);

    // Nor on the next visit, which retries the revoke instead.
    authSession.dispose();
    authStore = createAuthStore();
    crossTab = new FakeCrossTabSync();
    authSession = createAuthSession({ authApi, authStore, crossTabSync: crossTab });
    setRefreshHandler(authSession.refreshThroughSdk);
    await expect(authSession.bootstrap('protected')).resolves.toBe('anonymous');
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    expect(authApi.logout).toHaveBeenCalledTimes(2);
  });

  it('does not restore the session when another tab signed out without reaching this one', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(unavailable());
    await authSession.bootstrap('protected');
    // Another tab of this browser signs out, the server does not confirm it, and its broadcast
    // does not arrive here.
    const otherTabStore = createAuthStore();
    const otherTab = createAuthSession({
      authApi: {
        csrf: vi.fn(),
        refresh: vi.fn(),
        logout: vi.fn(async () => {
          throw new NetworkError('Network Error');
        }),
      },
      authStore: otherTabStore,
      crossTabSync: new FakeCrossTabSync(),
    });
    otherTabStore.getState().setSession('other-tab-token', user);
    await otherTab.logout();
    otherTab.dispose();

    await vi.advanceTimersByTimeAsync(2_000);

    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    expect(authApi.logout).toHaveBeenCalledTimes(1);
    expect(authStore.getState()).toMatchObject({ lifecycle: 'anonymous', accessToken: null });
    await expectNoMoreAttempts();
  });

  describe('in several tabs at once', () => {
    afterEach(() => {
      delete (navigator as { locks?: LockManager }).locks;
    });

    function withLocks(request: LockManager['request']) {
      Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
    }

    /** The restore lock, held by another tab until `released` settles. */
    function lockHeldUntil(released: Promise<void>) {
      const request = vi.fn(async (_name: string, callback: () => unknown) => {
        await released;
        return callback();
      });
      withLocks(request as unknown as LockManager['request']);
      return request;
    }

    // Tabs that all retry when the browser is back online would otherwise present the same refresh
    // cookie at once, and the server revokes the session when it sees a rotated cookie again.
    it('restores one tab at a time', async () => {
      vi.mocked(authApi.refresh).mockRejectedValueOnce(new NetworkError('Network Error'));
      await authSession.bootstrap('protected');
      const otherTabDone = deferred<void>();
      const request = lockHeldUntil(otherTabDone.promise);

      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
      expect(request).toHaveBeenCalledWith('parkio.auth.restore', expect.any(Function));
      expect(authApi.refresh).toHaveBeenCalledTimes(1);

      otherTabDone.resolve();
      await vi.advanceTimersByTimeAsync(0);

      expect(authApi.refresh).toHaveBeenCalledTimes(2);
      expect(authStore.getState().lifecycle).toBe('authenticated');
    });

    // From the review of #727: a restore that waits for the lock must not run once this tab has
    // settled. A refresh then could sign the tab back in, or replay the cookie of a sign-out.
    it.each([
      ['another tab signs out', () => crossTab.emitRemoteDestruction()],
      ['the user signs out', () => void authSession.logout()],
    ])('does not refresh when %s while the restore waits for the lock', async (_label, signOut) => {
      vi.mocked(authApi.refresh).mockRejectedValueOnce(new NetworkError('Network Error'));
      await authSession.bootstrap('protected');
      const otherTabDone = deferred<void>();
      lockHeldUntil(otherTabDone.promise);
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);

      signOut();
      otherTabDone.resolve();
      await vi.advanceTimersByTimeAsync(0);

      expect(authApi.refresh).toHaveBeenCalledTimes(1);
      expect(authStore.getState()).toMatchObject({ lifecycle: 'anonymous', accessToken: null });
    });

    // A tab queued behind another tab's slow restore shows the waiting state too.
    it('shows the waiting state while another tab holds the lock for long', async () => {
      const otherTabDone = deferred<void>();
      lockHeldUntil(otherTabDone.promise);
      const restoring = authSession.bootstrap('protected');

      await vi.advanceTimersByTimeAsync(5_000);
      expect(authStore.getState()).toMatchObject({ lifecycle: 'bootstrapping', restorePending: true });
      expect(authApi.refresh).not.toHaveBeenCalled();

      otherTabDone.resolve();
      await expect(restoring).resolves.toBe('authenticated');
      expect(authApi.refresh).toHaveBeenCalledTimes(1);
    });

    it('restores without the lock when the browser refuses it', async () => {
      withLocks((async () => {
        throw new DOMException('Locks are not available here.', 'SecurityError');
      }) as unknown as LockManager['request']);

      await expect(authSession.bootstrap('protected')).resolves.toBe('authenticated');
      expect(authApi.refresh).toHaveBeenCalledTimes(1);
    });
  });

  it('stops retrying when the runtime is disposed', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(unavailable());
    await authSession.bootstrap('protected');

    authSession.dispose();

    await expectNoMoreAttempts();
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('refresh convergence and stale-result protection', () => {
  it('synchronizes identity after a successful refresh', async () => {
    const changes = vi.fn();
    authStore.subscribeIdentityChanges(changes);

    await expect(authSession.refreshThroughSdk()).resolves.toBe('fresh-token');

    expect(authStore.getState().identity.userId).toBe(user.id);
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it('tears down a refresh failure once and emits one invalidation', async () => {
    authStore.getState().setSession('stale-token', user);
    const epochBeforeFailure = authStore.getState().sessionEpoch;
    vi.mocked(authApi.refresh).mockRejectedValueOnce(
      new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')),
    );

    await expect(authSession.refreshThroughSdk()).resolves.toBeNull();
    authSession.handleSdkUnauthorized();

    expect(authStore.getState().lifecycle).toBe('anonymous');
    expect(authStore.getState().sessionEpoch).toBe(epochBeforeFailure + 1);
    expect(crossTab.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
  });

  // #672 (AUTH-06): only a definite 401 from the refresh endpoint ends the session.
  it.each([
    ['a 5xx', () => new ServerError(503, errorBody('SERVICE_UNAVAILABLE'))],
    ['a 429', () => new RateLimitError(errorBody('RATE_LIMITED'))],
    ['a timeout', () => new TimeoutError('Request timed out.', { timeoutMs: 30_000 })],
    ['an offline network', () => new NetworkError('Network Error')],
  ])('keeps the session, here and in other tabs, when the refresh fails with %s', async (_label, transient) => {
    authStore.getState().setSession('valid-token', user);
    const epochBefore = authStore.getState().sessionEpoch;
    const failure = transient();
    vi.mocked(authApi.refresh).mockRejectedValueOnce(failure);

    // The SDK fails the call that needed the refresh with this error, and refreshes again next time.
    await expect(authSession.refreshThroughSdk()).rejects.toBe(failure);

    expect(authStore.getState().lifecycle).toBe('authenticated');
    expect(authStore.getState().accessToken).toBe('valid-token');
    expect(authStore.getState().sessionEpoch).toBe(epochBefore);
    expect(crossTab.broadcastSessionDestruction).not.toHaveBeenCalled();
  });

  // D-P15 (WAUTH-09): every call would fail as expired, so the session ends in this tab. Nothing is
  // revoked and no other tab is told: the cookie may still hold the session.
  it.each(['FORBIDDEN', 'CSRF_TOKEN_REQUIRED'])(
    'ends the session in this tab only when its renewal is refused with %s',
    async (code) => {
      authStore.getState().setSession('valid-token', user);
      vi.mocked(authApi.refresh).mockRejectedValueOnce(new ForbiddenError(errorBody(code)));

      await expect(authSession.refreshThroughSdk()).resolves.toBeNull();
      authSession.handleSdkUnauthorized();

      expect(authStore.getState()).toMatchObject({
        lifecycle: 'anonymous',
        accessToken: null,
        sessionRenewalRefused: true,
        sessionEndedElsewhere: false,
      });
      expect(authApi.logout).not.toHaveBeenCalled();
      expect(crossTab.broadcastSessionDestruction).not.toHaveBeenCalled();
      // The next page load asks again: the cookie may still hold the session.
      expect(localStorage.getItem('parkio.sessionHint')).toBe('session');
    },
  );

  it('settles a page load whose restore is refused that way signed out, with nothing to explain', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(new ForbiddenError(errorBody('FORBIDDEN')));

    await expect(authSession.bootstrap('protected')).resolves.toBe('anonymous');

    expect(authStore.getState().sessionRenewalRefused).toBe(false);
    expect(authApi.logout).not.toHaveBeenCalled();
    expect(crossTab.broadcastSessionDestruction).not.toHaveBeenCalled();
  });

  it('prevents logout during refresh from restoring the late result', async () => {
    authStore.getState().setSession('initial-token', user);
    let release: (response: AuthResponse) => void = () => {};
    vi.mocked(authApi.refresh).mockImplementationOnce(
      () =>
        new Promise<AuthResponse>((resolve) => {
          release = resolve;
        }),
    );

    const refresh = authSession.refreshThroughSdk();
    const logout = authSession.logout();
    release(authResponse('late-token'));

    await expect(refresh).resolves.toBeNull();
    authSession.handleSdkUnauthorized();
    await expect(logout).resolves.toEqual({ backendSucceeded: true });
    expect(authStore.getState().accessToken).toBeNull();
    expect(authStore.getState().lifecycle).toBe('anonymous');
  });

  it('does not let a late refresh for identity A overwrite identity B', async () => {
    authStore.getState().setSession('identity-a-token', user);
    const refreshResult = deferred<AuthResponse>();
    vi.mocked(authApi.refresh).mockReturnValueOnce(refreshResult.promise);

    const refresh = authSession.refreshThroughSdk();
    authStore.getState().setSession('identity-b-token', replacementUser);
    const replacementEpoch = authStore.getState().sessionEpoch;
    refreshResult.resolve(authResponse('late-identity-a-token'));

    await expect(refresh).resolves.toBeNull();
    authSession.handleSdkUnauthorized();

    expect(authStore.getState().accessToken).toBe('identity-b-token');
    expect(authStore.getState().identity.userId).toBe(replacementUser.id);
    expect(authStore.getState().sessionEpoch).toBe(replacementEpoch);
  });

  it('does not let a stale refresh failure tear down identity B', async () => {
    authStore.getState().setSession('identity-a-token', user);
    const refreshResult = deferred<AuthResponse>();
    vi.mocked(authApi.refresh).mockReturnValueOnce(refreshResult.promise);

    const refresh = authSession.refreshThroughSdk();
    authStore.getState().setSession('identity-b-token', replacementUser);
    const replacementEpoch = authStore.getState().sessionEpoch;
    refreshResult.reject(new Error('late refresh failure'));

    await expect(refresh).resolves.toBeNull();
    authSession.handleSdkUnauthorized();

    expect(authStore.getState().accessToken).toBe('identity-b-token');
    expect(authStore.getState().identity.userId).toBe(replacementUser.id);
    expect(authStore.getState().sessionEpoch).toBe(replacementEpoch);
    expect(crossTab.broadcastSessionDestruction).not.toHaveBeenCalled();
  });

  it('does not let a late refresh overwrite a newer account-state transition', async () => {
    authStore.getState().setSession('identity-a-token', user);
    const refreshResult = deferred<AuthResponse>();
    vi.mocked(authApi.refresh).mockReturnValueOnce(refreshResult.promise);

    const refresh = authSession.refreshThroughSdk();
    authStore.getState().markAccountRestricted('ACCOUNT_NOT_ACTIVE');
    const restrictedEpoch = authStore.getState().sessionEpoch;
    refreshResult.resolve(authResponse('late-active-token'));

    await expect(refresh).resolves.toBeNull();
    authSession.handleSdkUnauthorized();

    expect(authStore.getState().lifecycle).toBe('account-restricted');
    expect(authStore.getState().restriction).toBe('ACCOUNT_NOT_ACTIVE');
    expect(authStore.getState().sessionEpoch).toBe(restrictedEpoch);
  });

  it('does not let a late refresh restore a remotely invalidated session', async () => {
    authStore.getState().setSession('identity-a-token', user);
    const refreshResult = deferred<AuthResponse>();
    vi.mocked(authApi.refresh).mockReturnValueOnce(refreshResult.promise);

    const refresh = authSession.refreshThroughSdk();
    crossTab.emitRemoteDestruction();
    const invalidatedEpoch = authStore.getState().sessionEpoch;
    refreshResult.resolve(authResponse('late-token'));

    await expect(refresh).resolves.toBeNull();
    authSession.handleSdkUnauthorized();

    expect(authStore.getState().lifecycle).toBe('anonymous');
    expect(authStore.getState().accessToken).toBeNull();
    expect(authStore.getState().sessionEpoch).toBe(invalidatedEpoch);
    expect(crossTab.broadcastSessionDestruction).not.toHaveBeenCalled();
  });
});

describe('logout and remote invalidation', () => {
  it.each([
    ['is missing', () => null as unknown as Storage],
    [
      'is forbidden',
      () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    ],
  ])('tells the server of a sign-out where localStorage %s (RVW-2)', async (_, storage) => {
    authStore.getState().setSession('current-access', user);
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(storage);

    await expect(authSession.logout()).resolves.toEqual({ backendSucceeded: true });

    expect(authApi.logout).toHaveBeenCalledOnce();
    expect(authStore.getState().isAuthenticated).toBe(false);
  });

  it('clears and broadcasts after successful SDK logout', async () => {
    authStore.getState().setSession('access', user);

    await expect(authSession.logout()).resolves.toEqual({ backendSucceeded: true });

    expect(authApi.logout).toHaveBeenCalledTimes(1);
    expect(authStore.getState().lifecycle).toBe('anonymous');
    expect(crossTab.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
  });

  it('clears and broadcasts when backend logout fails', async () => {
    authStore.getState().setSession('access', user);
    vi.mocked(authApi.logout).mockRejectedValueOnce(new Error('offline'));

    await expect(authSession.logout()).resolves.toEqual({ backendSucceeded: false });

    expect(authStore.getState().lifecycle).toBe('anonymous');
    expect(crossTab.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
  });

  it('keeps repeated logout idempotent', async () => {
    authStore.getState().setSession('access', user);
    const epochBeforeLogout = authStore.getState().sessionEpoch;

    await authSession.logout();
    await authSession.logout();

    expect(authApi.logout).toHaveBeenCalledTimes(1);
    expect(authStore.getState().sessionEpoch).toBe(epochBeforeLogout + 1);
    expect(crossTab.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
  });

  // #672 (AUTH-07): the refresh cookie is HttpOnly, so only the server can revoke it. Until it
  // has, this browser must not restore the session on its own.
  describe('a sign-out the server has not confirmed', () => {
    /** A later visit: a new runtime over the same browser storage and cookie. */
    function nextVisit() {
      authSession.dispose();
      authStore = createAuthStore();
      crossTab = new FakeCrossTabSync();
      authSession = createAuthSession({ authApi, authStore, crossTabSync: crossTab });
      setRefreshHandler(authSession.refreshThroughSdk);
    }

    /**
     * The sign-out is over after `revokes` requests: the next visit sends no revoke, and no refresh
     * either, since the server has confirmed that the browser holds no session.
     */
    async function expectSignOutOver(revokes: number) {
      nextVisit();
      await expect(authSession.bootstrap('protected')).resolves.toBe('anonymous');
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
      expect(authApi.logout).toHaveBeenCalledTimes(revokes);
      expect(authApi.refresh).not.toHaveBeenCalled();
    }

    it('is not restored silently on the next visit; the revoke is retried instead', async () => {
      authStore.getState().setSession('access', user);
      vi.mocked(authApi.logout).mockRejectedValueOnce(new NetworkError('Network Error'));
      await expect(authSession.logout()).resolves.toEqual({ backendSucceeded: false });

      nextVisit();
      vi.mocked(authApi.logout).mockRejectedValueOnce(new NetworkError('Network Error'));

      await expect(authSession.bootstrap('protected')).resolves.toBe('anonymous');
      expect(authApi.refresh).not.toHaveBeenCalled();
      expect(authApi.logout).toHaveBeenCalledTimes(2);
      expect(authStore.getState().accessToken).toBeNull();

      // Still unconfirmed: the visit after that does not restore it either.
      nextVisit();
      await expect(authSession.bootstrap('protected')).resolves.toBe('anonymous');
      expect(authApi.refresh).not.toHaveBeenCalled();
      expect(authApi.logout).toHaveBeenCalledTimes(3);
    });

    it('stays pending when the tab closes before the server answers', async () => {
      authStore.getState().setSession('access', user);
      vi.mocked(authApi.logout).mockReturnValueOnce(new Promise<LogoutOutcome>(() => undefined));
      void authSession.logout();

      nextVisit();

      await expect(authSession.bootstrap('protected')).resolves.toBe('anonymous');
      expect(authApi.refresh).not.toHaveBeenCalled();
    });

    it('ends once a retried revoke succeeds', async () => {
      authStore.getState().setSession('access', user);
      vi.mocked(authApi.logout).mockRejectedValueOnce(new NetworkError('Network Error'));
      await authSession.logout();
      nextVisit();
      await authSession.bootstrap('protected');
      expect(authApi.logout).toHaveBeenCalledTimes(2);

      await expectSignOutOver(2);
    });

    it('ends when the server answers that the cookie holds no session (401)', async () => {
      authStore.getState().setSession('access', user);
      vi.mocked(authApi.logout).mockRejectedValueOnce(new NetworkError('Network Error'));
      await authSession.logout();
      nextVisit();
      vi.mocked(authApi.logout).mockRejectedValueOnce(
        new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')),
      );
      await authSession.bootstrap('protected');

      await expectSignOutOver(2);
    });

    // From the review of #697: a refresh another tab started before this sign-out must not
    // restore the session (and so end the pending sign-out) when it resolves afterwards.
    it('is not ended by a refresh that resolves after another tab signed out', async () => {
      const refreshInTabB = deferred<AuthResponse>();
      const authApiB: Pick<AuthApi, 'csrf' | 'logout' | 'refresh'> = {
        csrf: vi.fn(async () => 'csrf-test-value'),
        logout: vi.fn(async () => {
          throw new NetworkError('Network Error');
        }),
        refresh: vi.fn(() => refreshInTabB.promise),
      };
      const storeB = createAuthStore();
      const tabB = createAuthSession({
        authApi: authApiB,
        authStore: storeB,
        crossTabSync: new FakeCrossTabSync(),
      });
      setRefreshHandler(tabB.refreshThroughSdk);
      const bootstrapB = tabB.bootstrap('protected');
      expect(authApiB.refresh).toHaveBeenCalledTimes(1);

      // Tab A signs out; the server does not confirm.
      authStore.getState().setSession('access', user);
      vi.mocked(authApi.logout).mockRejectedValueOnce(new NetworkError('Network Error'));
      await authSession.logout();

      refreshInTabB.resolve(authResponse('rotated-in-tab-b'));

      await expect(bootstrapB).resolves.toBe('anonymous');
      expect(storeB.getState().accessToken).toBeNull();
      // Tab B tries to revoke the cookie its refresh rotated, instead of restoring it.
      expect(authApiB.logout).toHaveBeenCalledTimes(1);
      tabB.dispose();

      nextVisit();
      await expect(authSession.bootstrap('protected')).resolves.toBe('anonymous');
      expect(authApi.refresh).not.toHaveBeenCalled();
    });

    // #735: this tab's revoke presented the cookie the refresh was rotating, which revokes nothing,
    // so the cookie the refresh brings back is revoked too.
    it('revokes again when this tab signs out while its own refresh is in flight', async () => {
      authStore.getState().setSession('initial-token', user);
      const refresh = deferred<AuthResponse>();
      vi.mocked(authApi.refresh).mockReturnValueOnce(refresh.promise);
      const refreshing = authSession.refreshThroughSdk();
      vi.mocked(authApi.logout).mockRejectedValueOnce(new NetworkError('Network Error'));
      await authSession.logout();

      refresh.resolve(authResponse('late-token'));

      await expect(refreshing).resolves.toBeNull();
      expect(authApi.logout).toHaveBeenCalledTimes(2);
      expect(authStore.getState().accessToken).toBeNull();
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });

    it('ends when the user signs in again', async () => {
      authStore.getState().setSession('access', user);
      vi.mocked(authApi.logout).mockRejectedValueOnce(new NetworkError('Network Error'));
      await authSession.logout();

      authStore.getState().setSession('new-sign-in', user);
      nextVisit();

      await expect(authSession.bootstrap('protected')).resolves.toBe('authenticated');
      expect(authApi.refresh).toHaveBeenCalledTimes(1);
      expect(authApi.logout).toHaveBeenCalledTimes(1);
    });

    it('treats a 401 from logout as nothing to revoke, not as a failure', async () => {
      authStore.getState().setSession('access', user);
      vi.mocked(authApi.logout).mockRejectedValueOnce(
        new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')),
      );

      await expect(authSession.logout()).resolves.toEqual({ backendSucceeded: true });
      expect(authStore.getState().lifecycle).toBe('anonymous');

      await expectSignOutOver(1);
    });

    it('is not left behind by a confirmed sign-out', async () => {
      authStore.getState().setSession('access', user);
      await expect(authSession.logout()).resolves.toEqual({ backendSucceeded: true });

      await expectSignOutOver(1);
    });

    it('does not keep a later session from being restored', async () => {
      authStore.getState().setSession('access', user);
      await expect(authSession.logout()).resolves.toEqual({ backendSucceeded: true });
      await expectSignOutOver(1);

      // A sign-in, in this tab or another.
      authStore.getState().setSession('new-sign-in', user);
      nextVisit();

      await expect(authSession.bootstrap('protected')).resolves.toBe('authenticated');
      expect(authApi.csrf).toHaveBeenCalledTimes(1);
      expect(authApi.refresh).toHaveBeenCalledTimes(1);
      expect(authApi.logout).toHaveBeenCalledTimes(1);
    });
  });

  it('applies remote destruction locally without echoing it', () => {
    authStore.getState().setSession('access', user);
    const epochBeforeRemoteDestruction = authStore.getState().sessionEpoch;

    crossTab.emitRemoteDestruction();
    crossTab.emitRemoteDestruction();

    expect(authStore.getState().lifecycle).toBe('anonymous');
    expect(authStore.getState().sessionEpoch).toBe(epochBeforeRemoteDestruction + 1);
    expect(crossTab.broadcastSessionDestruction).not.toHaveBeenCalled();
  });
});

/**
 * #735: a refresh rotates the browser's refresh cookie on the server. When a sign-out presents the
 * cookie that the refresh is rotating, the server revokes nothing, and the refresh's answer then puts
 * the new cookie back into the browser. After a sign-out, here or in another tab, the browser must
 * hold no refresh cookie that the server still accepts, whatever the order of the answers.
 */
describe('a sign-out while a refresh is in flight', () => {
  type Kind = 'refresh' | 'logout' | 'login';

  interface Exchange {
    /** The server handles the request. */
    handle(): void;
    /** The server's answer, with its Set-Cookie, reaches the browser. */
    answer(): void;
    /** The request ends with `error` before the server handles it (a timeout, a lost connection). */
    fail(error: Error): void;
  }

  /**
   * One browser's cookie jar and the server's refresh tokens. A request carries the cookie in the jar
   * when it is sent. A held request waits for the test to have the server handle it and to deliver
   * the answer; any other request is handled and answered at once.
   */
  class CookieServer {
    jar: string | null = 'cookie-1';
    readonly sent: string[] = [];
    private readonly accepted = new Set(['cookie-1']);
    private readonly issued = new Set(['cookie-1']);
    /** The account each cookie's session belongs to: a refresh answers for it. */
    private readonly owners = new Map<string, User>([['cookie-1', user]]);
    private rotations = 1;
    private readonly holding: Record<Kind, number> = { refresh: 0, logout: 0, login: 0 };
    private readonly held: Record<Kind, Exchange[]> = { refresh: [], logout: [], login: [] };
    private unavailable = 0;
    private logins = 0;
    /** Whether auth-service knows `expectedUserId`; an older one ignores it. */
    bindsSignOut = true;

    readonly api: Pick<AuthApi, 'csrf' | 'logout' | 'refresh'> = {
      // Not held or counted: these tests follow the cookie, which the CSRF token never changes.
      csrf: async () => 'csrf-test-value',
      refresh: () =>
        this.request<AuthResponse>('refresh', (cookie) => {
          if (this.unavailable > 0) {
            this.unavailable -= 1;
            return { fail: new ServerError(503, errorBody('SERVICE_UNAVAILABLE')) };
          }
          if (cookie && this.accepted.has(cookie)) {
            this.accepted.delete(cookie);
            this.rotations += 1;
            const rotated = `cookie-${this.rotations}`;
            const owner = this.owners.get(cookie) ?? user;
            this.accepted.add(rotated);
            this.issued.add(rotated);
            this.owners.set(rotated, owner);
            return {
              setCookie: rotated,
              value: { ...authResponse(`access-${this.rotations}`), user: owner },
            };
          }
          if (cookie && this.issued.has(cookie)) {
            // Reuse of a rotated cookie revokes the whole session.
            this.accepted.clear();
          }
          return { fail: new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')) };
        }),
      logout: (_refreshToken, { expectedUserId } = {}) =>
        this.request<LogoutOutcome>('logout', (cookie) => {
          if (!cookie) {
            return { fail: new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')) };
          }
          if (this.bindsSignOut && expectedUserId && this.accepted.has(cookie) && this.owners.get(cookie)?.id !== expectedUserId) {
            // The live session of another account than the one signing out: it stays, cookie included.
            return { value: { revoked: false } };
          }
          // Revokes the presented cookie if it is still active; a rotated one is already spent.
          this.accepted.delete(cookie);
          return { setCookie: null, value: { revoked: true } };
        }),
    };

    /**
     * Account B's sign-in, as `LoginPage` sends it: the answer puts B's new session cookie in the
     * browser. It can be held like any other request.
     */
    signInAsB(): Promise<AuthResponse> {
      return this.signInAs(replacementUser, 'access-b');
    }

    /** A sign-in of `account`, as `signInAsB()` is B's. */
    signInAs(account: User, accessToken: string): Promise<AuthResponse> {
      return this.request<AuthResponse>('login', () => {
        this.logins += 1;
        const cookie = `login-${this.logins}`;
        this.accepted.add(cookie);
        this.issued.add(cookie);
        this.owners.set(cookie, account);
        return { setCookie: cookie, value: { ...authResponse(accessToken), user: account } };
      });
    }

    /**
     * A sign-in, of the first account again, that does not take its turn with the cookie: its cookie
     * lands in the browser at once.
     */
    login() {
      this.logins += 1;
      const cookie = `login-${this.logins}`;
      this.accepted.add(cookie);
      this.issued.add(cookie);
      this.owners.set(cookie, user);
      this.jar = cookie;
    }

    /** A password change, or a sign-out of all devices: the browser keeps its cookie, which holds nothing now. */
    endEverySessionOf(account: User) {
      for (const [cookie, owner] of this.owners) {
        if (owner.id === account.id) this.accepted.delete(cookie);
      }
    }

    /** Whether the browser holds a refresh cookie that the server would still accept. */
    get liveCookieInBrowser(): boolean {
      return this.jar !== null && this.accepted.has(this.jar);
    }

    hold(kind: Kind) {
      this.holding[kind] += 1;
    }

    unavailableOnce() {
      this.unavailable += 1;
    }

    take(kind: Kind): Exchange {
      const exchange = this.held[kind].shift();
      if (!exchange) {
        throw new Error(`No ${kind} request is waiting.`);
      }
      return exchange;
    }

    private request<T>(
      kind: Kind,
      serve: (cookie: string | null) => { setCookie?: string | null; value?: T; fail?: Error },
    ): Promise<T> {
      const cookie = this.jar;
      this.sent.push(`${kind} ${cookie ?? 'without a cookie'}`);
      return new Promise<T>((resolve, reject) => {
        let outcome: ReturnType<typeof serve> | null = null;
        const exchange: Exchange = {
          handle: () => {
            outcome = serve(cookie);
          },
          answer: () => {
            if (!outcome) {
              throw new Error(`The server has not handled the ${kind} request yet.`);
            }
            if (outcome.setCookie !== undefined) {
              this.jar = outcome.setCookie;
            }
            if (outcome.fail) {
              reject(outcome.fail);
            } else {
              resolve(outcome.value as T);
            }
          },
          fail: (error) => {
            reject(error);
          },
        };
        if (this.holding[kind] > 0) {
          this.holding[kind] -= 1;
          this.held[kind].push(exchange);
        } else {
          exchange.handle();
          exchange.answer();
        }
      });
    }
  }

  /**
   * The Web Locks of one browser, shared by its tabs: one holder at a time, in request order. With
   * `ifAvailable`, a request that would have to wait gets no lock (`null`) at once instead. A request
   * whose `signal` aborts while it waits leaves the queue and rejects with the signal's reason; one
   * that already holds the lock is not affected. As in the browser, `ifAvailable` takes no signal.
   *
   * As in the browser, the next holder starts a task after the release, so the releasing caller goes
   * on first, as it does when both are in one tab. With `nextHolderFirst` the next holder starts
   * before that caller goes on, as one in another tab can, which runs in a process of its own:
   * whatever a holder must do before others get the cookie then has to happen in its turn.
   */
  function installLocks({ nextHolderFirst = false } = {}) {
    const waiting: Array<() => void> = [];
    let held = false;
    const releaseToNext = () => {
      const next = waiting.shift();
      if (!next) {
        held = false;
      } else if (nextHolderFirst) {
        queueMicrotask(next);
      } else {
        setTimeout(next, 0);
      }
    };
    const request = (
      name: string,
      optionsOrCallback: LockOptions | ((lock: Lock | null) => unknown),
      maybeCallback?: (lock: Lock | null) => unknown,
    ) => {
      const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback;
      const callback = (typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback)!;
      const { signal } = options;
      if (options.ifAvailable && signal) {
        // As in the browser: a request that never waits takes no signal to stop its wait.
        return Promise.reject(new DOMException('ifAvailable with a signal', 'NotSupportedError'));
      }
      if (signal?.aborted) {
        return Promise.reject(signal.reason);
      }
      if (options.ifAvailable && held) {
        return Promise.resolve().then(() => callback(null));
      }
      return new Promise<unknown>((resolve, reject) => {
        // A request still waiting for the lock leaves the queue when its signal aborts.
        const leaveQueue = () => {
          const place = waiting.indexOf(start);
          if (place >= 0) {
            waiting.splice(place, 1);
            reject(signal?.reason);
          }
        };
        const start = () => {
          signal?.removeEventListener('abort', leaveQueue);
          let turn: Promise<unknown>;
          try {
            turn = Promise.resolve(callback({ name, mode: 'exclusive' } as Lock));
          } catch (error) {
            turn = Promise.reject(error);
          }
          turn.then(
            (value) => {
              releaseToNext();
              resolve(value);
            },
            (error: unknown) => {
              releaseToNext();
              reject(error);
            },
          );
        };
        if (held) {
          waiting.push(start);
          signal?.addEventListener('abort', leaveQueue, { once: true });
        } else {
          held = true;
          queueMicrotask(start);
        }
      });
    };
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
  }

  /** Lets every answer and continuation that is ready run. */
  async function settle() {
    for (let turn = 0; turn < 10; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  interface Tab {
    readonly store: AuthStore;
    readonly sync: FakeCrossTabSync;
    readonly session: AuthSession;
  }

  let server: CookieServer;
  const tabs: Tab[] = [];

  function openTab(signedIn: boolean): Tab {
    const store = createAuthStore();
    const sync = new FakeCrossTabSync();
    const tab = { store, sync, session: createAuthSession({ authApi: server.api, authStore: store, crossTabSync: sync }) };
    tabs.push(tab);
    if (signedIn) {
      store.getState().setSession('access-1', user);
    }
    return tab;
  }

  /** What the browser's BroadcastChannel does with a sign-out in `from`. */
  function deliverSignOut(to: Tab) {
    to.sync.emitRemoteDestruction();
  }

  /** What the browser does in its other tabs when one of them stores a pending sign-out. */
  function deliverPendingSignOut() {
    const key = 'parkio.signOutPending';
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }));
  }

  /** A later page load over the same browser storage and cookie. */
  async function nextPageLoad() {
    const visit = openTab(false);
    setRefreshHandler(visit.session.refreshThroughSdk);
    await visit.session.bootstrap('protected');
    return visit;
  }

  beforeEach(() => {
    server = new CookieServer();
  });

  afterEach(() => {
    tabs.splice(0).forEach((tab) => tab.session.dispose());
    delete (navigator as { locks?: LockManager }).locks;
  });

  describe.each([
    ['an expired access token', 'refresh'],
    ['a restore retry while the session waits', 'restore'],
  ] as const)('with a refresh for %s', (_label, start) => {
    /** Starts the refresh in `tab`, held at the server, carrying cookie-1. */
    async function startRefresh(tab: Tab): Promise<{ readonly refreshing: Promise<unknown> }> {
      if (start === 'refresh') {
        server.hold('refresh');
        return { refreshing: tab.session.refreshThroughSdk() };
      }
      setRefreshHandler(tab.session.refreshThroughSdk);
      server.unavailableOnce();
      await tab.session.bootstrap('protected');
      expect(tab.store.getState().restorePending).toBe(true);
      server.hold('refresh');
      return { refreshing: tab.session.retryRestore() };
    }

    it('revokes the rotated cookie when the sign-out answers first (no Web Locks)', async () => {
      const tab = openTab(start === 'refresh');
      server.hold('logout');
      const { refreshing } = await startRefresh(tab);
      const signingOut = tab.session.logout();
      await settle();
      // Without Web Locks the revoke goes out at once, with the cookie the refresh is rotating.
      expect(server.sent.slice(-2)).toEqual(['refresh cookie-1', 'logout cookie-1']);

      const refresh = server.take('refresh');
      const revoke = server.take('logout');
      refresh.handle();
      revoke.handle();
      revoke.answer();
      await settle();
      refresh.answer();
      await settle();

      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      await refreshing;
      expect(server.sent.at(-1)).toBe('logout cookie-2');
      expect(server.liveCookieInBrowser).toBe(false);
      expect(tab.store.getState().accessToken).toBeNull();
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });

    it('revokes the newest cookie: the sign-out waits for the refresh (Web Locks)', async () => {
      installLocks();
      const tab = openTab(start === 'refresh');
      const { refreshing } = await startRefresh(tab);
      const signingOut = tab.session.logout();
      await settle();
      // The revoke waits for its turn, so it never presents the cookie the refresh is rotating.
      expect(server.sent.at(-1)).toBe('refresh cookie-1');

      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await settle();

      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      await refreshing;
      expect(server.sent).not.toContain('logout cookie-1');
      expect(server.sent).toContain('logout cookie-2');
      expect(server.liveCookieInBrowser).toBe(false);
      expect(tab.store.getState().accessToken).toBeNull();
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });
  });

  describe('from another tab', () => {
    it('revokes the rotated cookie when the sign-out answers first (no Web Locks)', async () => {
      const tabA = openTab(true);
      const tabB = openTab(true);
      server.hold('refresh');
      server.hold('logout');
      const refreshing = tabA.session.refreshThroughSdk();
      const signingOut = tabB.session.logout();
      deliverSignOut(tabA);
      await settle();
      expect(server.sent).toEqual(['refresh cookie-1', 'logout cookie-1']);

      const refresh = server.take('refresh');
      const revoke = server.take('logout');
      refresh.handle();
      revoke.handle();
      revoke.answer();
      await settle();
      refresh.answer();
      await settle();

      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      await expect(refreshing).resolves.toBeNull();
      expect(server.sent.at(-1)).toBe('logout cookie-2');
      expect(server.liveCookieInBrowser).toBe(false);
      expect(tabA.store.getState().accessToken).toBeNull();
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });

    it('revokes the newest cookie: the sign-out waits for the other tab\'s refresh (Web Locks)', async () => {
      installLocks();
      const tabA = openTab(true);
      const tabB = openTab(true);
      server.hold('refresh');
      const refreshing = tabA.session.refreshThroughSdk();
      await settle();
      const signingOut = tabB.session.logout();
      deliverSignOut(tabA);
      await settle();
      expect(server.sent).toEqual(['refresh cookie-1']);

      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await settle();

      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      await expect(refreshing).resolves.toBeNull();
      expect(server.sent).not.toContain('logout cookie-1');
      expect(server.sent).toContain('logout cookie-2');
      expect(server.liveCookieInBrowser).toBe(false);
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });
  });

  // A revoke that went out before the refresh's answer left the sign-out confirmed, so the refresh
  // marks it pending again before it revokes the rotated cookie: if that revoke fails, the next
  // visit retries it instead of restoring the session.
  it('keeps the sign-out pending when the revoke of the rotated cookie fails (no Web Locks)', async () => {
    const tab = openTab(true);
    server.hold('refresh');
    server.hold('logout');
    const refreshing = tab.session.refreshThroughSdk();
    const signingOut = tab.session.logout();
    await settle();
    const refresh = server.take('refresh');
    const revoke = server.take('logout');
    refresh.handle();
    revoke.handle();
    revoke.answer();
    await settle();
    server.hold('logout');
    refresh.answer();
    await settle();
    expect(server.sent.at(-1)).toBe('logout cookie-2');
    server.take('logout').fail(new NetworkError('Network Error'));
    await settle();
    await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
    await refreshing;
    expect(localStorage.getItem('parkio.signOutPending')).not.toBeNull();

    // The next visit revokes cookie-2 instead of restoring the session from it.
    const nextVisit = openTab(false);
    setRefreshHandler(nextVisit.session.refreshThroughSdk);
    await expect(nextVisit.session.bootstrap('protected')).resolves.toBe('anonymous');

    expect(server.sent.at(-1)).toBe('logout cookie-2');
    expect(server.sent.filter((request) => request.startsWith('refresh'))).toHaveLength(1);
    expect(server.liveCookieInBrowser).toBe(false);
    expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
  });

  // The other order: the refresh answers while the revoke is still in flight.
  it('revokes the rotated cookie when the refresh answers first (no Web Locks)', async () => {
    const tab = openTab(true);
    server.hold('refresh');
    server.hold('logout');
    const refreshing = tab.session.refreshThroughSdk();
    const signingOut = tab.session.logout();
    await settle();
    const refresh = server.take('refresh');
    const revoke = server.take('logout');
    refresh.handle();
    revoke.handle();
    refresh.answer();
    await settle();
    revoke.answer();
    await settle();

    await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
    await expect(refreshing).resolves.toBeNull();
    expect(server.sent).toContain('logout cookie-2');
    expect(server.liveCookieInBrowser).toBe(false);
    expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
  });

  // From the review of #745: the revoke waits for the lock, and the user may sign in again before it
  // gets it. The sign-in ends the sign-out, so its revoke must not present the new session's cookie.
  // Since #750 the app's sign-in takes its turn as well, so it now comes after the revoke; most tests
  // here keep a sign-in that does not (`signIn`), so the revoke's own check stays covered.
  describe('when the user signs in again while the revoke waits for the lock (Web Locks)', () => {
    /** A refresh in `tab` that holds the lock and stalls, as one does until the request timeout. */
    async function stallRefresh(tab: Tab) {
      server.hold('refresh');
      const refreshing = tab.session.refreshThroughSdk();
      await settle();
      return { refreshing, timeOut: () => server.take('refresh').fail(new TimeoutError('Request timed out.', { timeoutMs: 30_000 })) };
    }

    /**
     * The user signs in, in `tab`, without taking a turn: the login sets the new cookie at once, and
     * the store adopts its session. `AuthSession.signIn` is the sign-in that takes its turn (#750).
     */
    function signIn(tab: Tab) {
      server.login();
      tab.store.getState().setSession('access-new', user);
    }

    it('keeps the new session when the sign-in is in the same tab', async () => {
      installLocks();
      const tab = openTab(true);
      const { refreshing, timeOut } = await stallRefresh(tab);
      const signingOut = tab.session.logout();
      await settle();
      expect(tab.store.getState().accessToken).toBeNull();

      signIn(tab);
      timeOut();
      await settle();

      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      await expect(refreshing).resolves.toBeNull();
      expect(server.sent).not.toContain('logout login-1');
      expect(server.jar).toBe('login-1');
      expect(server.liveCookieInBrowser).toBe(true);
      expect(tab.store.getState().accessToken).toBe('access-new');
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });

    it('keeps the new session when the sign-in is in another tab', async () => {
      installLocks();
      const tabA = openTab(true);
      const tabB = openTab(true);
      const tabC = openTab(false);
      const { timeOut } = await stallRefresh(tabA);
      const signingOut = tabB.session.logout();
      deliverSignOut(tabA);
      await settle();

      signIn(tabC);
      timeOut();
      await settle();

      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      expect(server.sent).not.toContain('logout login-1');
      expect(server.liveCookieInBrowser).toBe(true);
      expect(tabC.store.getState().accessToken).toBe('access-new');
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });

    // #750: the sign-in takes its turn too, so the refresh's answer can no longer land after it and
    // put the signed-out account's cookie back.
    it('keeps the new account and its cookie when it signs in in another tab', async () => {
      installLocks();
      const tabA = openTab(true);
      const tabB = openTab(true);
      server.hold('refresh');
      const refreshing = tabA.session.refreshThroughSdk();
      await settle();
      const signingOut = tabB.session.logout();
      deliverSignOut(tabA);
      await settle();
      const signingIn = tabB.session.signIn(() => server.signInAsB());
      await settle();
      expect(server.sent).toEqual(['refresh cookie-1']);

      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await settle();

      await expect(refreshing).resolves.toBeNull();
      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      await expect(signingIn).resolves.toMatchObject({ user: { id: replacementUser.id } });
      // The refresh's answer came first, and its cookie was revoked for the sign-out; the login's last.
      expect(server.sent).toEqual(['refresh cookie-1', 'logout cookie-2', 'login without a cookie']);
      expect(server.jar).toBe('login-1');
      expect(server.liveCookieInBrowser).toBe(true);
      expect(tabB.store.getState()).toMatchObject({ accessToken: 'access-b', user: { id: replacementUser.id } });
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });

    // A guard for a sign-in that did not take its turn (the store adopted it directly): under the lock
    // a sign-out that is no longer pending was ended by a sign-in, so it is not marked pending again.
    // The refresh's cookie then replaces the sign-in's, which is why `signIn` takes the lock (#750).
    it('does not mark the sign-out pending again over a sign-in that did not take its turn', async () => {
      installLocks();
      const tabA = openTab(true);
      const tabB = openTab(true);
      server.hold('refresh');
      const refreshing = tabA.session.refreshThroughSdk();
      await settle();
      const signingOut = tabB.session.logout();
      deliverSignOut(tabA);
      await settle();
      signIn(tabB);

      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await settle();

      await expect(refreshing).resolves.toBeNull();
      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
      expect(server.sent.filter((request) => request.startsWith('logout'))).toEqual([]);
      expect(server.jar).toBe('cookie-2');
      expect(tabB.store.getState().accessToken).toBe('access-new');
    });

    // When the sign-out cannot be marked pending, only a sign-in in this tab can end it.
    it('still revokes when the sign-out could not be marked pending (storage full)', async () => {
      installLocks();
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key === 'parkio.signOutPending') {
          throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        }
        setItem.call(this, key, value);
      });
      const tab = openTab(true);
      server.hold('refresh');
      const refreshing = tab.session.refreshThroughSdk();
      await settle();
      const signingOut = tab.session.logout();
      await settle();

      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await settle();

      await expect(refreshing).resolves.toBeNull();
      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      expect(server.sent).toContain('logout cookie-2');
      expect(server.liveCookieInBrowser).toBe(false);
    });

    it('lets a second sign-out after the sign-in revoke the new session', async () => {
      installLocks();
      const tab = openTab(true);
      const { timeOut } = await stallRefresh(tab);
      const firstSignOut = tab.session.logout();
      await settle();
      signIn(tab);

      const secondSignOut = tab.session.logout();

      // It signs this tab out again at once, instead of joining the first one's revoke.
      expect(tab.store.getState().accessToken).toBeNull();
      expect(localStorage.getItem('parkio.signOutPending')).not.toBeNull();
      timeOut();
      await settle();
      await expect(firstSignOut).resolves.toEqual({ backendSucceeded: true });
      await expect(secondSignOut).resolves.toEqual({ backendSucceeded: true });
      expect(server.sent.filter((request) => request.startsWith('logout'))).toEqual(['logout login-1']);
      expect(server.liveCookieInBrowser).toBe(false);
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });
  });

  // #751: a revoke's answer can arrive after the user signed in and out again, and it ends only the
  // sign-out it belongs to. Here the older revoke goes out without a cookie (it has expired), so its
  // answer is a 401 with no Set-Cookie, and the new session's cookie stays in the browser.
  describe('when an older revoke ends after a newer sign-out (#751)', () => {
    it("sends the newer sign-out's revoke (Web Locks)", async () => {
      installLocks();
      const tab = openTab(true);
      server.jar = null;
      server.hold('logout');
      const firstSignOut = tab.session.logout();
      await settle();
      const firstRevoke = server.take('logout');
      firstRevoke.handle();
      // A sign-in that does not wait for the revoke (the app's does since #750), then a second
      // sign-out, whose revoke waits for the lock.
      server.login();
      tab.store.getState().setSession('access-new', user);
      const secondSignOut = tab.session.logout();
      await settle();

      firstRevoke.answer();
      await settle();

      await expect(firstSignOut).resolves.toEqual({ backendSucceeded: true });
      await expect(secondSignOut).resolves.toEqual({ backendSucceeded: true });
      expect(server.sent).toEqual(['logout without a cookie', 'logout login-1']);
      expect(server.liveCookieInBrowser).toBe(false);
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });

    it('keeps the newer sign-out pending, and the next visit sends its revoke (no Web Locks)', async () => {
      const tab = openTab(true);
      server.jar = null;
      server.hold('logout');
      const firstSignOut = tab.session.logout();
      await settle();
      const firstRevoke = server.take('logout');
      firstRevoke.handle();
      await tab.session.signIn(() => server.signInAsB());
      server.hold('logout');
      const secondSignOut = tab.session.logout();
      await settle();
      expect(server.sent).toEqual(['logout without a cookie', 'login without a cookie', 'logout login-1']);

      firstRevoke.answer();
      await settle();
      await expect(firstSignOut).resolves.toEqual({ backendSucceeded: true });
      expect(localStorage.getItem('parkio.signOutPending')).not.toBeNull();
      server.take('logout').fail(new NetworkError('Network Error'));
      await expect(secondSignOut).resolves.toEqual({ backendSucceeded: false });

      // The next visit revokes the new session's cookie instead of restoring the session from it.
      const nextVisit = openTab(false);
      setRefreshHandler(nextVisit.session.refreshThroughSdk);
      await expect(nextVisit.session.bootstrap('protected')).resolves.toBe('anonymous');
      expect(server.sent.at(-1)).toBe('logout login-1');
      expect(server.sent.filter((request) => request.startsWith('refresh'))).toEqual([]);
      expect(server.liveCookieInBrowser).toBe(false);
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });

    it('keeps the newer sign-out pending when the older revoke is a retry (no Web Locks)', async () => {
      // A sign-out that the server never confirmed: the browser was offline.
      const firstVisit = openTab(true);
      server.jar = null;
      server.hold('logout');
      const firstSignOut = firstVisit.session.logout();
      await settle();
      server.take('logout').fail(new NetworkError('Network Error'));
      await expect(firstSignOut).resolves.toEqual({ backendSucceeded: false });

      // The next visit retries the revoke. Before its 401 arrives, the user signs in and out again in
      // another tab, and that sign-out's revoke fails.
      const retryingTab = openTab(false);
      setRefreshHandler(retryingTab.session.refreshThroughSdk);
      server.hold('logout');
      const restoring = retryingTab.session.bootstrap('protected');
      await settle();
      const retry = server.take('logout');
      retry.handle();
      const signingInTab = openTab(false);
      await signingInTab.session.signIn(() => server.signInAsB());
      server.hold('logout');
      const secondSignOut = signingInTab.session.logout();
      await settle();
      retry.answer();
      await expect(restoring).resolves.toBe('anonymous');
      server.take('logout').fail(new NetworkError('Network Error'));
      await expect(secondSignOut).resolves.toEqual({ backendSucceeded: false });
      expect(server.sent).toEqual([
        'logout without a cookie',
        'logout without a cookie',
        'login without a cookie',
        'logout login-1',
      ]);

      // The visit after that retries the newer sign-out's revoke.
      const nextVisit = openTab(false);
      setRefreshHandler(nextVisit.session.refreshThroughSdk);
      await expect(nextVisit.session.bootstrap('protected')).resolves.toBe('anonymous');
      expect(server.sent.at(-1)).toBe('logout login-1');
      expect(server.liveCookieInBrowser).toBe(false);
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });

    // Versions before #751 stored '1'. A sign-out that one left pending is still retried.
    it('still retries the revoke of a sign-out that an earlier version left pending', async () => {
      localStorage.setItem('parkio.signOutPending', '1');
      const nextVisit = openTab(false);
      setRefreshHandler(nextVisit.session.refreshThroughSdk);

      await expect(nextVisit.session.bootstrap('protected')).resolves.toBe('anonymous');

      expect(server.sent).toEqual(['logout cookie-1']);
      expect(server.liveCookieInBrowser).toBe(false);
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });
  });

  /**
   * #750: on a shared device, account A signs out while a refresh is in flight, and account B signs
   * in. If the refresh's answer lands after the login's, its Set-Cookie puts A's rotated cookie in
   * place of B's, and B's tabs would restore A's account at their next refresh.
   */
  describe('a sign-in while a refresh is in flight', () => {
    it('lands its cookie last when it signs in in the same tab (Web Locks)', async () => {
      installLocks();
      const tab = openTab(true);
      server.hold('refresh');
      const refreshing = tab.session.refreshThroughSdk();
      await settle();
      const signingOut = tab.session.logout();
      const signingIn = tab.session.signIn(() => server.signInAsB());
      await settle();
      // The sign-in waits for its turn, behind the refresh and the revoke.
      expect(server.sent).toEqual(['refresh cookie-1']);

      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await settle();

      await refreshing;
      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      await expect(signingIn).resolves.toMatchObject({ user: { id: replacementUser.id } });
      expect(server.sent).toEqual(['refresh cookie-1', 'logout cookie-2', 'login without a cookie']);
      expect(server.jar).toBe('login-1');
      expect(server.liveCookieInBrowser).toBe(true);
      expect(tab.store.getState()).toMatchObject({ accessToken: 'access-b', user: { id: replacementUser.id } });
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });

    // The sign-in adopts its session before its turn ends, so a sign-out queued behind it (here, in
    // another tab still on the old account) sees the sign-in and does not revoke the new cookie.
    it('keeps its session from a sign-out queued behind it (Web Locks)', async () => {
      installLocks({ nextHolderFirst: true });
      const tabB = openTab(false);
      const tabY = openTab(true);
      server.hold('login');
      const signingIn = tabB.session.signIn(() => server.signInAsB());
      await settle();
      const signingOut = tabY.session.logout();
      await settle();
      expect(server.sent).toEqual(['login cookie-1']);

      const login = server.take('login');
      login.handle();
      login.answer();
      await settle();

      await expect(signingIn).resolves.toMatchObject({ user: { id: replacementUser.id } });
      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      expect(server.sent).toEqual(['login cookie-1']);
      expect(server.jar).toBe('login-1');
      expect(server.liveCookieInBrowser).toBe(true);
      expect(tabB.store.getState().accessToken).toBe('access-b');
    });

    it('says when it has to wait for another request, and not otherwise (Web Locks)', async () => {
      installLocks();
      const tab = openTab(true);
      const waiting = vi.fn();
      server.hold('refresh');
      const refreshing = tab.session.refreshThroughSdk();
      await settle();
      void tab.session.logout();

      const signingIn = tab.session.signIn(() => server.signInAsB(), { onWaiting: waiting });
      await settle();
      expect(waiting).toHaveBeenCalledTimes(1);
      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await refreshing;
      await signingIn;

      // A sign-in that gets its turn at once says nothing.
      await tab.session.logout();
      await tab.session.signIn(() => server.signInAsB(), { onWaiting: waiting });
      expect(waiting).toHaveBeenCalledTimes(1);
    });

    // Without Web Locks the sign-in cannot wait for the refresh. When the refresh's answer replaces
    // the new account's cookie with the signed-out account's, that cookie is revoked instead of kept:
    // the new session then ends at its next refresh, and never turns into the other account.
    it('revokes the signed-out account\'s cookie when it replaces the new one (no Web Locks)', async () => {
      const tab = openTab(true);
      server.hold('refresh');
      const refreshing = tab.session.refreshThroughSdk();
      await settle();
      const refresh = server.take('refresh');
      refresh.handle();
      await tab.session.logout();
      await tab.session.signIn(() => server.signInAsB());
      expect(server.jar).toBe('login-1');

      refresh.answer();
      await settle();

      await expect(refreshing).resolves.toBeNull();
      expect(server.sent.at(-1)).toBe('logout cookie-2');
      expect(server.liveCookieInBrowser).toBe(false);
      expect(tab.store.getState()).toMatchObject({ accessToken: 'access-b', user: { id: replacementUser.id } });
    });

    // #768: the visitor left the login page while the sign-in waited for its turn.
    it('sends no login when it is cancelled while it waits for its turn (Web Locks)', async () => {
      installLocks();
      const tab = openTab(true);
      server.hold('refresh');
      const refreshing = tab.session.refreshThroughSdk();
      await settle();
      const leaving = new AbortController();
      const outcome = tab.session
        .signIn(() => server.signInAsB(), { signal: leaving.signal })
        .then(
          () => 'signed in',
          (error: unknown) => error,
        );
      await settle();

      leaving.abort();
      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await refreshing;
      await settle();

      await expect(outcome).resolves.toMatchObject({ name: 'AbortError' });
      // Not later, and not without the lock either: the cancelled wait is not a refused lock.
      expect(server.sent).toEqual(['refresh cookie-1']);
      expect(tab.store.getState()).toMatchObject({ accessToken: 'access-2', user: { id: user.id } });
    });

    // #768: the browser gives the lock to the sign-in a task after the refresh releases it, and ignores
    // an abort from then on. An abort in between still keeps the login from going out.
    it('sends no login when it is cancelled after its turn came, before the login went out (Web Locks)', async () => {
      installLocks();
      const tab = openTab(true);
      server.hold('refresh');
      const refreshing = tab.session.refreshThroughSdk();
      await settle();
      const leaving = new AbortController();
      const outcome = tab.session
        .signIn(() => server.signInAsB(), { signal: leaving.signal })
        .then(
          () => 'signed in',
          (error: unknown) => error,
        );
      await settle();
      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await refreshing;

      leaving.abort();
      await settle();

      await expect(outcome).resolves.toMatchObject({ name: 'AbortError' });
      expect(server.sent).toEqual(['refresh cookie-1']);
      expect(tab.store.getState().user?.id).toBe(user.id);
    });

    // #778: the abort checks around the `ifAvailable` probe, which the page's sign-in makes first.
    describe('cancelled around the probe', () => {
      // Without Web Locks nothing waits: only this check stands before the login.
      it('sends nothing when it is cancelled before it starts (no Web Locks)', async () => {
        const tab = openTab(false);
        const waiting = vi.fn();
        const leaving = new AbortController();
        leaving.abort();

        await expect(
          tab.session.signIn(() => server.signInAsB(), { onWaiting: waiting, signal: leaving.signal }),
        ).rejects.toMatchObject({ name: 'AbortError' });

        expect(server.sent).toEqual([]);
        expect(waiting).not.toHaveBeenCalled();
      });

      it('sends no login when it is cancelled before the probe hands it the free lock (Web Locks)', async () => {
        installLocks();
        const tab = openTab(false);
        const waiting = vi.fn();
        const leaving = new AbortController();

        const signingIn = tab.session.signIn(() => server.signInAsB(), {
          onWaiting: waiting,
          signal: leaving.signal,
        });
        leaving.abort();

        await expect(signingIn).rejects.toMatchObject({ name: 'AbortError' });
        expect(server.sent).toEqual([]);
        expect(waiting).not.toHaveBeenCalled();
      });

      it('neither waits nor sends a login when it is cancelled while the probe finds the lock busy (Web Locks)', async () => {
        installLocks();
        const tab = openTab(true);
        server.hold('refresh');
        const refreshing = tab.session.refreshThroughSdk();
        await settle();
        const waiting = vi.fn();
        const leaving = new AbortController();

        const outcome = tab.session
          .signIn(() => server.signInAsB(), { onWaiting: waiting, signal: leaving.signal })
          .then(
            () => 'signed in',
            (error: unknown) => error,
          );
        leaving.abort();
        const refresh = server.take('refresh');
        refresh.handle();
        refresh.answer();
        await refreshing;
        await settle();

        await expect(outcome).resolves.toMatchObject({ name: 'AbortError' });
        expect(waiting).not.toHaveBeenCalled();
        expect(server.sent).toEqual(['refresh cookie-1']);
      });
    });

    // #768: once the login has gone out, the server may already have set the new cookie, so the
    // sign-in finishes and adopts its session; only the page that is gone stays out of it.
    it('finishes when it is cancelled after its login went out (Web Locks)', async () => {
      installLocks();
      const tab = openTab(false);
      server.hold('login');
      const leaving = new AbortController();
      const signingIn = tab.session.signIn(() => server.signInAsB(), { signal: leaving.signal });
      await settle();
      expect(server.sent).toEqual(['login cookie-1']);

      leaving.abort();
      const login = server.take('login');
      login.handle();
      login.answer();

      await expect(signingIn).resolves.toMatchObject({ user: { id: replacementUser.id } });
      expect(tab.store.getState()).toMatchObject({ accessToken: 'access-b', user: { id: replacementUser.id } });
      expect(server.jar).toBe('login-1');
    });
  });

  // #767: a browser holds one refresh cookie. After another account signs in, in another tab, a tab
  // still on the first account would get the other account's session at its next refresh.
  describe('a refresh that answers for another account (#767)', () => {
    it.each([
      ['Web Locks', true],
      ['no Web Locks', false],
    ])('signs this tab out instead of switching it to that account (%s)', async (_label, withLocks) => {
      if (withLocks) {
        installLocks();
      }
      const tabA = openTab(true);
      const tabB = openTab(false);
      await tabB.session.signIn(() => server.signInAsB());

      await expect(tabA.session.refreshThroughSdk()).resolves.toBeNull();
      // What the SDK does with the failed call that wanted the refresh.
      tabA.session.handleSdkUnauthorized();

      expect(tabA.store.getState()).toMatchObject({ accessToken: null, user: null, lifecycle: 'anonymous' });
      // The other account's session stays: its cookie is not revoked, and no tab is told to sign out.
      expect(server.sent).toEqual(['login cookie-1', 'refresh login-1']);
      expect(server.liveCookieInBrowser).toBe(true);
      expect(tabA.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();

      // A request this tab sent with A's token gets its 401 late, and the SDK refreshes again. The
      // tab stays signed out: no refresh goes out, so nothing can be replayed as the other account.
      await expect(tabA.session.refreshThroughSdk()).resolves.toBeNull();
      tabA.session.handleSdkUnauthorized();
      expect(tabA.store.getState()).toMatchObject({ accessToken: null, user: null, lifecycle: 'anonymous' });
      expect(server.sent).toEqual(['login cookie-1', 'refresh login-1']);
      expect(tabA.sync.broadcastSessionDestruction).not.toHaveBeenCalled();

      // A refresh for the account a tab holds works as before.
      await expect(tabB.session.refreshThroughSdk()).resolves.toBe('access-3');
      expect(tabB.store.getState()).toMatchObject({ accessToken: 'access-3', user: { id: replacementUser.id } });
    });

    it('lets the tab refresh again once it signs in again (Web Locks)', async () => {
      installLocks();
      const tabA = openTab(true);
      const tabB = openTab(false);
      await tabB.session.signIn(() => server.signInAsB());
      await expect(tabA.session.refreshThroughSdk()).resolves.toBeNull();
      // The sign-in page tells the visitor why (#778).
      expect(tabA.store.getState().signedOutForAnotherAccount).toBe(true);

      await tabA.session.signIn(() => server.signInAs(user, 'access-a'));

      expect(tabA.store.getState().signedOutForAnotherAccount).toBe(false);
      expect(tabA.store.getState()).toMatchObject({ accessToken: 'access-a', user: { id: user.id } });
      await expect(tabA.session.refreshThroughSdk()).resolves.toBe('access-3');
      expect(server.sent.at(-1)).toBe('refresh login-2');
      expect(tabA.store.getState()).toMatchObject({ accessToken: 'access-3', user: { id: user.id } });
    });

    // #777: an identity change in this tab while the refresh is out, such as provisioning beginning,
    // is no sign-in. With the answer for the account signed in in another tab, this tab signs out as
    // above, and that account's live cookie is not revoked.
    it.each([
      ['Web Locks', true],
      ['no Web Locks', false],
    ])('does not take an identity change during the refresh for a sign-in (%s)', async (_label, withLocks) => {
      if (withLocks) {
        installLocks();
      }
      const tabA = openTab(true);
      const tabB = openTab(false);
      await tabB.session.signIn(() => server.signInAsB());
      server.hold('refresh');
      const refreshing = tabA.session.refreshThroughSdk();
      await settle();

      tabA.store.getState().beginProvisioning();
      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();

      await expect(refreshing).resolves.toBeNull();
      expect(tabA.store.getState()).toMatchObject({ accessToken: null, user: null });
      expect(server.sent).toEqual(['login cookie-1', 'refresh login-1']);
      expect(server.liveCookieInBrowser).toBe(true);
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    });

    // A late 403 ACCOUNT_NOT_ACTIVE for the old account's request can still mark the signed-out tab
    // restricted, and a sign-out in another tab then clears it once more. Only a session starting in
    // this tab ends the hold, and its notice.
    it('keeps the hold and its notice through a later sign-out, until a session starts', async () => {
      const tabA = openTab(true);
      const tabB = openTab(false);
      await tabB.session.signIn(() => server.signInAsB());
      await expect(tabA.session.refreshThroughSdk()).resolves.toBeNull();

      tabA.session.handleAccountNotActive();
      deliverSignOut(tabA);

      expect(tabA.store.getState().signedOutForAnotherAccount).toBe(true);
      await expect(tabA.session.refreshThroughSdk()).resolves.toBeNull();
      expect(server.sent).toEqual(['login cookie-1', 'refresh login-1']);
      expect(tabA.store.getState().user).toBeNull();
    });

    // #778: the account whose session ended here takes its own pending registration profile along.
    it('clears its own pending registration profile when it signs this tab out', async () => {
      const tabA = openTab(true);
      const tabB = openTab(false);
      await tabB.session.signIn(() => server.signInAsB());
      setPendingProfile({ displayName: 'Driver A' }, user.id);

      await expect(tabA.session.refreshThroughSdk()).resolves.toBeNull();

      expect(getPendingProfile()).toBeNull();
    });

    // B may have registered in this browser: its preparing page then still has B's details to claim.
    it("keeps the other account's pending registration profile when it signs this tab out", async () => {
      const tabA = openTab(true);
      const tabB = openTab(false);
      await tabB.session.signIn(() => server.signInAsB());
      setPendingProfile({ displayName: 'Driver B' }, replacementUser.id);

      await expect(tabA.session.refreshThroughSdk()).resolves.toBeNull();

      expect(tabA.store.getState().user).toBeNull();
      expect(getPendingProfile()).toMatchObject({ ownerUserId: replacementUser.id, displayName: 'Driver B' });
    });
  });

  /**
   * Tab A still shows account X after Y signed in in tab B: the browser's one refresh cookie is Y's
   * now. A sign-out in tab A is X's, so it must not take Y's session along.
   */
  describe('a sign-out in a tab whose account another one has replaced', () => {
    async function supersededTab() {
      const tabA = openTab(true);
      const tabB = openTab(false);
      await tabB.session.signIn(() => server.signInAsB());
      return { tabA, tabB };
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      ['Web Locks', true],
      ['no Web Locks', false],
    ])("ends only this tab and leaves the other account's session alone (%s)", async (_label, withLocks) => {
      if (withLocks) installLocks();
      const { tabA, tabB } = await supersededTab();

      await expect(tabA.session.logout()).resolves.toEqual({ backendSucceeded: true });

      expect(tabA.store.getState()).toMatchObject({ accessToken: null, user: null, lifecycle: 'anonymous' });
      expect(server.sent).toEqual(['login cookie-1', 'logout login-1']);
      expect(server.liveCookieInBrowser).toBe(true);
      expect(tabA.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
      // Y's tab renews its session, and a page load restores it.
      await expect(tabB.session.refreshThroughSdk()).resolves.toBe('access-2');
      const nextVisit = openTab(false);
      setRefreshHandler(nextVisit.session.refreshThroughSdk);
      await expect(nextVisit.session.bootstrap('protected')).resolves.toBe('authenticated');
      expect(nextVisit.store.getState().user?.id).toBe(replacementUser.id);
    });

    it('names the account on a page served over plain HTTP, which has no crypto.randomUUID', async () => {
      vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const { tabA } = await supersededTab();
      const values = new Set<string | null>();
      for (let i = 0; i < 2; i += 1) {
        server.hold('logout');
        void tabA.session.logout();
        await settle();
        values.add(localStorage.getItem('parkio.signOutPending'));
        const revoke = server.take('logout');
        revoke.handle();
        revoke.answer();
        await settle();
        await tabA.session.signIn(() => server.signInAs(user, `access-again-${i}`));
      }

      // Two sign-outs, two values, each with the account after the space.
      expect([...values].map((value) => value?.split(' ')[1])).toEqual([user.id, user.id]);
    });

    // A request this tab sent with X's token gets its 401 after the sign-out, and the SDK refreshes.
    it.each([
      ['Web Locks', true],
      ['no Web Locks', false],
    ])('never turns the signed-out tab into the other account (%s)', async (_label, withLocks) => {
      if (withLocks) installLocks();
      const { tabA } = await supersededTab();
      server.hold('logout');
      const signingOut = tabA.session.logout();
      const lateRefresh = tabA.session.refreshThroughSdk();
      await settle();
      const revoke = server.take('logout');
      revoke.handle();
      revoke.answer();
      await signingOut;

      await expect(lateRefresh).resolves.toBeNull();
      tabA.session.handleSdkUnauthorized();
      await expect(tabA.session.refreshThroughSdk()).resolves.toBeNull();
      tabA.session.handleSdkUnauthorized();

      expect(tabA.store.getState()).toMatchObject({ accessToken: null, user: null, lifecycle: 'anonymous' });
      expect(server.sent.filter((request) => request.startsWith('refresh'))).toEqual([]);
      expect(server.liveCookieInBrowser).toBe(true);
      expect(tabA.sync.broadcastSessionDestruction).not.toHaveBeenCalled();

      // A sign-in in this tab ends that, as after any sign-out.
      await tabA.session.signIn(() => server.signInAs(user, 'access-a'));
      await expect(tabA.session.refreshThroughSdk()).resolves.toMatch(/^access-/);
      expect(tabA.store.getState().user?.id).toBe(user.id);
    });

    // The sign-out is pending in the browser's storage while the server cannot be reached. Every tab
    // retries it, and each retry has to stay the sign-out of X.
    it("keeps the other account signed in when the sign-out is retried by its tab or a page load", async () => {
      installLocks();
      const { tabA, tabB } = await supersededTab();
      server.hold('logout');
      const signingOut = tabA.session.logout();
      await settle();
      server.take('logout').fail(new NetworkError('Network Error'));
      await expect(signingOut).resolves.toEqual({ backendSucceeded: false });
      expect(localStorage.getItem('parkio.signOutPending')).not.toBeNull();

      const nextVisit = openTab(false);
      setRefreshHandler(nextVisit.session.refreshThroughSdk);
      await expect(nextVisit.session.bootstrap('protected')).resolves.toBe('authenticated');
      expect(nextVisit.store.getState().user?.id).toBe(replacementUser.id);
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();

      await expect(tabB.session.refreshThroughSdk()).resolves.toMatch(/^access-/);
      expect(tabB.store.getState().user?.id).toBe(replacementUser.id);
      expect(server.liveCookieInBrowser).toBe(true);
    });

    it("lets a refresh of the other account's tab finish when the sign-out overlaps it", async () => {
      installLocks();
      const { tabA, tabB } = await supersededTab();
      server.hold('refresh');
      const refreshing = tabB.session.refreshThroughSdk();
      await settle();
      const signingOut = tabA.session.logout();
      await settle();

      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await settle();

      await expect(refreshing).resolves.toBe('access-2');
      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });
      expect(tabB.store.getState()).toMatchObject({ accessToken: 'access-2', user: { id: replacementUser.id } });
      expect(server.liveCookieInBrowser).toBe(true);
      expect(tabA.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
    });

    it("ends another tab still on the signed-out account at its next refresh, not the other account's", async () => {
      installLocks();
      const { tabA } = await supersededTab();
      const tabC = openTab(true);
      server.hold('logout');
      const signingOut = tabA.session.logout();
      await settle();
      server.take('logout').fail(new NetworkError('Network Error'));
      await signingOut;

      await expect(tabC.session.refreshThroughSdk()).resolves.toBeNull();

      expect(tabC.store.getState()).toMatchObject({ user: null, signedOutForAnotherAccount: true });
      expect(server.liveCookieInBrowser).toBe(true);
    });

    it("keeps the other account's pending registration profile", async () => {
      const { tabA } = await supersededTab();
      setPendingProfile({ displayName: 'Driver B' }, replacementUser.id);

      await tabA.session.logout();

      expect(getPendingProfile()).toMatchObject({ ownerUserId: replacementUser.id });
    });

    // The suspended page after a refused sign-in: the store holds no user, and the tab's own account
    // is the last one it held.
    it('stays bound to the account this tab held after a sign-in of a third one was refused', async () => {
      const { tabA } = await supersededTab();
      await tabA.session.logout();
      tabA.session.handleAccountNotActive();
      expect(tabA.store.getState()).toMatchObject({ lifecycle: 'account-restricted', user: null });

      await expect(tabA.session.logout()).resolves.toEqual({ backendSucceeded: true });

      expect(tabA.store.getState().lifecycle).toBe('anonymous');
      expect(server.liveCookieInBrowser).toBe(true);
      expect(tabA.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
    });

    // Its tabs show an account that the visitor signed out of, whoever the cookie belongs to by now.
    it('signs the other tabs of the signed-out account out at once, and only those', async () => {
      const { tabA, tabB } = await supersededTab();
      const tabC = openTab(true);
      setPendingProfile({ displayName: 'Driver B' }, replacementUser.id);
      server.hold('logout');
      const signingOut = tabA.session.logout();
      deliverPendingSignOut();

      expect(tabC.store.getState()).toMatchObject({ accessToken: null, user: null, lifecycle: 'anonymous' });
      expect(tabB.store.getState()).toMatchObject({ accessToken: 'access-b', user: { id: replacementUser.id } });
      await settle();
      const revoke = server.take('logout');
      revoke.handle();
      revoke.answer();
      await signingOut;

      // A late 401 of a request that tab C sent does not turn it into the other account.
      await expect(tabC.session.refreshThroughSdk()).resolves.toBeNull();
      expect(tabC.store.getState().lifecycle).toBe('anonymous');
      expect(server.sent.filter((request) => request.startsWith('refresh'))).toEqual([]);
      expect(tabC.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
      expect(getPendingProfile()).toMatchObject({ ownerUserId: replacementUser.id });
      expect(server.liveCookieInBrowser).toBe(true);
      // A sign-in there starts a session again.
      await tabC.session.signIn(() => server.signInAs(user, 'access-c'));
      await expect(tabC.session.refreshThroughSdk()).resolves.toMatch(/^access-/);
    });

    // The signed-out tab closed before the server answered, so every tab heard of the sign-out. The
    // other account's session was not signed out of, and its cookie stays.
    it.each([
      ['Web Locks', true],
      ['no Web Locks', false],
    ])("keeps the other account's session when its refresh answers after the signed-out tab closed (%s)", async (_label, locks) => {
      if (locks) installLocks();
      const { tabA, tabB } = await supersededTab();
      server.hold('refresh');
      const refreshing = tabB.session.refreshThroughSdk();
      await settle();
      // With Web Locks the sign-out's request waits for the refresh anyway.
      if (!locks) server.hold('logout');
      void tabA.session.logout();
      await settle();
      window.dispatchEvent(new Event('pagehide'));
      deliverSignOut(tabB);
      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await refreshing;

      expect(server.liveCookieInBrowser).toBe(true);
    });

    it("keeps the other account's session when a third one's sign-out is pending as this tab's refresh answers (no Web Locks)", async () => {
      const { tabA } = await supersededTab();
      server.hold('refresh');
      const refreshing = tabA.session.refreshThroughSdk();
      await settle();
      const refresh = server.take('refresh');
      refresh.handle();
      await tabA.session.logout();
      const tabC = openTab(false);
      await tabC.session.signIn(() => server.signInAs({ ...user, id: 'user-third' }, 'access-third'));
      server.hold('logout');
      const signingOut = tabC.session.logout();
      await settle();
      server.take('logout').fail(new NetworkError('Network Error'));
      await signingOut;

      refresh.answer();
      await expect(refreshing).resolves.toBeNull();

      expect(tabA.store.getState().lifecycle).toBe('anonymous');
      expect(server.liveCookieInBrowser).toBe(true);
    });

    it('no longer listens for sign-outs in other tabs once its session handling has ended', () => {
      const tab = openTab(true);
      tab.session.dispose();
      localStorage.setItem('parkio.signOutPending', `value ${user.id}`);

      deliverPendingSignOut();

      expect(tab.store.getState().user?.id).toBe(user.id);
    });

    it('tells no tab of a late 401 after the sign-out', async () => {
      const { tabA } = await supersededTab();
      await tabA.session.logout();

      tabA.session.handleSdkUnauthorized();

      expect(tabA.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
    });

    // The other account's tab retries the pending sign-out before its refresh, and is itself signed out
    // by another tab meanwhile.
    it('sends no refresh for a tab whose session ended while it retried the sign-out', async () => {
      installLocks();
      const { tabA, tabB } = await supersededTab();
      server.hold('logout');
      const signingOut = tabA.session.logout();
      await settle();
      server.take('logout').fail(new NetworkError('Network Error'));
      await signingOut;
      server.hold('logout');
      const refreshing = tabB.session.refreshThroughSdk();
      await settle();
      deliverSignOut(tabB);
      const revoke = server.take('logout');
      revoke.handle();
      revoke.answer();

      await expect(refreshing).resolves.toBeNull();
      expect(server.sent.filter((request) => request.startsWith('refresh'))).toEqual([]);
    });

    it('signs every tab out, as before, with an auth-service that does not know the account check', async () => {
      const { tabA } = await supersededTab();
      server.bindsSignOut = false;

      await expect(tabA.session.logout()).resolves.toEqual({ backendSucceeded: true });

      expect(server.liveCookieInBrowser).toBe(false);
      expect(tabA.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
    });
  });

  // The browser remembers one pending sign-out. When the visitor signs out of two accounts, in a tab of
  // each, neither may be forgotten: the cookie ends, whichever of the two it belongs to.
  describe('two sign-outs of different accounts that overlap', () => {
    async function twoAccounts() {
      const oldTab = openTab(true);
      const newTab = openTab(false);
      await newTab.session.signIn(() => server.signInAsB());
      return { oldTab, newTab };
    }

    async function expectNoSessionLeft() {
      const visit = await nextPageLoad();
      expect(visit.store.getState()).toMatchObject({ lifecycle: 'anonymous', user: null });
      expect(server.liveCookieInBrowser).toBe(false);
      expect(localStorage.getItem('parkio.signOutPending')).toBeNull();
    }

    it('ends the session when both wait for a refresh (Web Locks)', async () => {
      installLocks();
      const { oldTab, newTab } = await twoAccounts();
      server.hold('refresh');
      const refreshing = newTab.session.refreshThroughSdk();
      await settle();
      const signingOut = [newTab.session.logout(), oldTab.session.logout()];
      await settle();
      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();

      await expect(refreshing).resolves.toBeNull();
      await expect(Promise.all(signingOut)).resolves.toEqual([{ backendSucceeded: true }, { backendSucceeded: true }]);
      expect(server.liveCookieInBrowser).toBe(false);
      await expectNoSessionLeft();
    });

    it.each([
      ['new account first', true],
      ['old account first', false],
    ])('ends the session when the first request is lost (%s)', async (_label, newFirst) => {
      installLocks();
      const { oldTab, newTab } = await twoAccounts();
      const [first, second] = newFirst ? [newTab, oldTab] : [oldTab, newTab];
      server.hold('logout');
      const signingOutFirst = first.session.logout();
      await settle();
      const signingOutSecond = second.session.logout();
      await settle();
      server.take('logout').fail(new NetworkError('Network Error'));

      await expect(signingOutFirst).resolves.toEqual({ backendSucceeded: false });
      await expect(signingOutSecond).resolves.toEqual({ backendSucceeded: true });
      expect(server.liveCookieInBrowser).toBe(false);
      await expectNoSessionLeft();
    });

    it.each([
      ['both requests are lost', true],
      ['both pages close before the requests reach the server', false],
    ])('ends the session at the next page load when %s', async (_label, fail) => {
      const { oldTab, newTab } = await twoAccounts();
      server.hold('logout');
      server.hold('logout');
      void newTab.session.logout();
      void oldTab.session.logout();
      await settle();
      if (fail) {
        server.take('logout').fail(new NetworkError('Network Error'));
        server.take('logout').fail(new NetworkError('Network Error'));
        await settle();
      }

      await expectNoSessionLeft();
    });

    it('tells the other tabs at once', async () => {
      const { oldTab, newTab } = await twoAccounts();
      server.hold('logout');
      server.hold('logout');
      void newTab.session.logout();
      void oldTab.session.logout();

      expect(oldTab.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
    });

    // Without Web Locks a refresh of the first account can answer after all of this, and puts that
    // account's cookie back in the browser.
    it("ends the first account's session that a late refresh brings back while the second one's sign-out is pending", async () => {
      const oldTab = openTab(true);
      const newTab = openTab(false);
      server.hold('refresh');
      const refreshing = oldTab.session.refreshThroughSdk();
      await settle();
      const refresh = server.take('refresh');
      refresh.handle();
      await oldTab.session.logout();
      await newTab.session.signIn(() => server.signInAsB());
      server.hold('logout');
      const signingOut = newTab.session.logout();
      await settle();
      server.take('logout').fail(new NetworkError('Network Error'));
      await signingOut;

      refresh.answer();
      await expect(refreshing).resolves.toBeNull();

      expect(server.liveCookieInBrowser).toBe(false);
      await expectNoSessionLeft();
    });
  });

  // Without Web Locks a refresh can answer after a sign-out or a sign-in in its tab, and puts the
  // cookie of its own account back. The revoke that follows names that account.
  describe('the revoke of a cookie that a late refresh put back (no Web Locks)', () => {
    it.each([
      ['a sign-out', (tab: Tab) => tab.session.logout()],
      ["another account's sign-in", (tab: Tab) => tab.session.signIn(() => server.signInAsB())],
    ])('names the account of the refresh after %s', async (_label, act) => {
      const tab = openTab(true);
      server.hold('refresh');
      const refreshing = tab.session.refreshThroughSdk();
      await settle();
      const refresh = server.take('refresh');
      refresh.handle();
      await act(tab);
      const logout = vi.spyOn(server.api, 'logout');
      refresh.answer();
      await refreshing;

      expect(logout).toHaveBeenCalledExactlyOnceWith(undefined, { expectedUserId: user.id });
      expect(server.liveCookieInBrowser).toBe(false);
    });
  });

  // The other tabs hear of a sign-out once the server has said whose session the cookie held. Whenever
  // that answer does not come, they sign out too.
  describe('what the other tabs hear of a sign-out', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    async function signOutHeldAtTheServer() {
      const tab = openTab(true);
      server.hold('logout');
      const signingOut = tab.session.logout();
      await settle();
      expect(tab.store.getState().lifecycle).toBe('anonymous');
      expect(tab.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
      return { tab, signingOut };
    }

    it('names the account to the server and tells them once its session is revoked', async () => {
      const logout = vi.spyOn(server.api, 'logout');
      const { tab, signingOut } = await signOutHeldAtTheServer();
      expect(logout).toHaveBeenCalledExactlyOnceWith(undefined, { expectedUserId: user.id });

      const revoke = server.take('logout');
      revoke.handle();
      revoke.answer();
      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });

      expect(tab.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
      expect(server.liveCookieInBrowser).toBe(false);
    });

    it('takes a pending registration profile of any account along then, as before', async () => {
      const tab = openTab(true);
      setPendingProfile({ displayName: 'Driver B' }, replacementUser.id);

      await tab.session.logout();

      expect(getPendingProfile()).toBeNull();
    });

    // An account registered in this browser and waiting for its e-mail link keeps its name.
    it('leaves the pending registration profile when the tab held no session', async () => {
      const tab = openTab(true);
      await tab.session.logout();
      setPendingProfile({ displayName: 'Driver B' }, replacementUser.id);
      tab.session.handleAccountNotActive();

      await tab.session.logout();

      expect(tab.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(2);
      expect(getPendingProfile()).toMatchObject({ ownerUserId: replacementUser.id });
    });

    it('tells them when the server cannot be reached', async () => {
      const { tab, signingOut } = await signOutHeldAtTheServer();

      server.take('logout').fail(new NetworkError('Network Error'));
      await expect(signingOut).resolves.toEqual({ backendSucceeded: false });

      expect(tab.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
    });

    it('tells them when the page goes away before the answer', async () => {
      const { tab } = await signOutHeldAtTheServer();

      window.dispatchEvent(new Event('pagehide'));

      expect(tab.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
    });

    it('tells them after five seconds without an answer, and only once', async () => {
      const tab = openTab(true);
      server.hold('logout');
      vi.useFakeTimers();
      const signingOut = tab.session.logout();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(tab.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(tab.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);

      const revoke = server.take('logout');
      revoke.handle();
      revoke.answer();
      await signingOut;
      expect(tab.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
    });

    it('tells them when this tab ends its session handling before the answer', async () => {
      const { tab } = await signOutHeldAtTheServer();

      tab.session.dispose();

      expect(tab.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
    });

    it('tells them of an earlier sign-out when the visitor signs in and out again before its answer', async () => {
      const { tab } = await signOutHeldAtTheServer();
      await tab.session.signIn(() => server.signInAs(user, 'access-again'));
      expect(tab.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
      server.hold('logout');

      void tab.session.logout();

      expect(tab.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
    });

    // Without Web Locks a sign-in does not wait for the sign-out before it. News that arrived after it
    // would end the new session.
    it.each([
      ['the request fails', () => server.take('logout').fail(new NetworkError('Network Error'))],
      ['the page goes away', () => void window.dispatchEvent(new Event('pagehide'))],
    ])('tells them nothing once another tab has signed in and %s', async (_label, happen) => {
      const { tab } = await signOutHeldAtTheServer();
      const tabB = openTab(false);
      await tabB.session.signIn(() => server.signInAsB());

      happen();
      await settle();

      expect(tab.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
      expect(server.liveCookieInBrowser).toBe(true);
    });

    it('tells them at once when this tab does not know its account', async () => {
      const tab = openTab(false);
      tab.store.getState().markAccountRestricted('ACCOUNT_NOT_ACTIVE');
      const logout = vi.spyOn(server.api, 'logout');
      server.hold('logout');

      void tab.session.logout();
      await settle();

      expect(tab.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
      expect(logout).toHaveBeenCalledExactlyOnceWith(undefined, { expectedUserId: undefined });
    });

    // The sign-out waits for its turn behind a sign-in in another tab: that session is not the one
    // this tab signed out of, so its tabs hear nothing.
    it('tells them nothing when a sign-in in another tab came first (Web Locks)', async () => {
      installLocks({ nextHolderFirst: true });
      const tabA = openTab(true);
      const tabB = openTab(false);
      server.hold('login');
      const signingIn = tabB.session.signIn(() => server.signInAsB());
      await settle();
      const signingOut = tabA.session.logout();
      await settle();
      const login = server.take('login');
      login.handle();
      login.answer();
      await signingIn;
      await signingOut;

      expect(server.sent).toEqual(['login cookie-1']);
      expect(tabA.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
    });

    // Another tab still on the account refreshed first, and revoked the cookie for this sign-out.
    it('tells them when another tab has already revoked the session for it (Web Locks)', async () => {
      installLocks();
      const tabA = openTab(true);
      const tabB = openTab(true);
      server.hold('refresh');
      const refreshing = tabB.session.refreshThroughSdk();
      await settle();
      const signingOut = tabA.session.logout();
      await settle();
      const refresh = server.take('refresh');
      refresh.handle();
      refresh.answer();
      await expect(refreshing).resolves.toBeNull();
      await expect(signingOut).resolves.toEqual({ backendSucceeded: true });

      expect(server.sent).toEqual(['refresh cookie-1', 'logout cookie-2']);
      expect(server.liveCookieInBrowser).toBe(false);
      expect(tabA.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
    });
  });

  // The answer to a password change, a reset or a sign-out of all devices can arrive late: whoever
  // has signed in on this browser by then stays signed in.
  describe('once the server has ended every session of an account', () => {
    it.each([
      ['Web Locks', true],
      ['no Web Locks', false],
    ])('signs out this tab and the account\'s other tabs, and drops the cookie left behind (%s)', async (_label, withLocks) => {
      if (withLocks) installLocks();
      const tab = openTab(true);
      const otherTab = openTab(true);
      server.endEverySessionOf(user);

      tab.session.destroyLocalSession();
      deliverPendingSignOut();

      expect(tab.store.getState()).toMatchObject({ accessToken: null, user: null, lifecycle: 'anonymous' });
      expect(otherTab.store.getState()).toMatchObject({ accessToken: null, user: null, lifecycle: 'anonymous' });
      await settle();
      expect(tab.sync.broadcastSessionDestruction).toHaveBeenCalledTimes(1);
      expect(server.sent).toEqual(['logout cookie-1']);
      expect(server.jar).toBeNull();
      // Nothing is left to ask the server on the next page load.
      const visit = await nextPageLoad();
      expect(visit.store.getState().lifecycle).toBe('anonymous');
      expect(server.sent).toEqual(['logout cookie-1']);
    });

    it.each([
      ['Web Locks', true],
      ['no Web Locks', false],
    ])('signs out only this tab when another account has signed in in another one (%s)', async (_label, withLocks) => {
      if (withLocks) installLocks();
      const tab = openTab(true);
      const nextAccountsTab = openTab(false);
      await nextAccountsTab.session.signIn(() => server.signInAsB());
      server.endEverySessionOf(user);

      tab.session.destroyLocalSession();
      deliverPendingSignOut();
      await settle();

      expect(tab.store.getState()).toMatchObject({ accessToken: null, user: null, lifecycle: 'anonymous' });
      expect(tab.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
      expect(nextAccountsTab.store.getState().user?.id).toBe(replacementUser.id);
      expect(server.liveCookieInBrowser).toBe(true);
      // Nor does a late 401 here turn this tab into that account.
      await expect(tab.session.refreshThroughSdk()).resolves.toBeNull();
      expect(tab.store.getState().lifecycle).toBe('anonymous');
      await expect(nextAccountsTab.session.refreshThroughSdk()).resolves.toMatch(/^access-/);
    });

    it('tells nobody in a tab that a sign-out in another one has signed out', async () => {
      const tab = openTab(true);
      const signedOutTab = openTab(true);
      const signingOut = signedOutTab.session.logout();
      deliverPendingSignOut();
      await signingOut;
      await signedOutTab.session.signIn(() => server.signInAsB());
      expect(tab.store.getState().lifecycle).toBe('anonymous');
      server.endEverySessionOf(user);

      tab.session.destroyLocalSession();
      await settle();

      expect(tab.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
      expect(server.sent).toEqual(['logout cookie-1', 'login without a cookie']);
      expect(server.liveCookieInBrowser).toBe(true);
    });

    // A reset link opens in a tab of its own, which does not know whose link it is.
    it.each([
      ['holds no session', () => undefined],
      ['was refused a sign-in', (tab: Tab) => tab.session.handleAccountNotActive()],
    ])('asks and tells nobody in a tab that %s', async (_label, happen) => {
      const nextAccountsTab = openTab(false);
      await nextAccountsTab.session.signIn(() => server.signInAsB());
      const tab = openTab(false);
      await tab.session.bootstrap('public');
      happen(tab);

      tab.session.destroyLocalSession();
      await settle();

      expect(tab.store.getState().lifecycle).toBe('anonymous');
      expect(tab.sync.broadcastSessionDestruction).not.toHaveBeenCalled();
      expect(server.sent).toEqual(['login cookie-1']);
      expect(server.liveCookieInBrowser).toBe(true);
    });
  });

  // Mid-session refreshes in two tabs would otherwise present the same cookie at once, and the
  // server's reuse detection would end the session for both.
  it('lets the refreshes of two tabs take turns with the cookie (Web Locks)', async () => {
    installLocks();
    const tabA = openTab(true);
    const tabB = openTab(true);
    server.hold('refresh');
    server.hold('refresh');

    const refreshingA = tabA.session.refreshThroughSdk();
    const refreshingB = tabB.session.refreshThroughSdk();
    await settle();
    expect(server.sent).toEqual(['refresh cookie-1']);
    const refreshA = server.take('refresh');
    refreshA.handle();
    refreshA.answer();
    await settle();
    expect(server.sent).toEqual(['refresh cookie-1', 'refresh cookie-2']);
    const refreshB = server.take('refresh');
    refreshB.handle();
    refreshB.answer();

    await expect(refreshingA).resolves.toBe('access-2');
    await expect(refreshingB).resolves.toBe('access-3');
    expect(server.liveCookieInBrowser).toBe(true);
  });
});

describe('a page that the browser kept and shows again (RVW-5)', () => {
  const show = (persisted: boolean) => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));

  beforeEach(() => {
    authStore.getState().setSession('kept-in-memory', user);
  });

  it.each([
    ['is confirmed', () => localStorage.setItem('parkio.sessionHint', 'none')],
    ['waits for the server', () => localStorage.setItem('parkio.signOutPending', `a-b-c ${user.id}`)],
  ])('is signed out at once when a sign-out elsewhere %s', (_, signOutElsewhere) => {
    signOutElsewhere();

    show(true);

    // Synchronously: before the browser can paint the page again.
    expect(authStore.getState()).toMatchObject({ lifecycle: 'anonymous', accessToken: null, user: null });
    expect(authStore.getState().sessionEndedElsewhere).toBe(true);
    expect(authApi.refresh).not.toHaveBeenCalled();
    expect(crossTab.broadcastSessionDestruction).not.toHaveBeenCalled();
  });

  it('asks the server, and is signed out when it knows no session', async () => {
    vi.mocked(authApi.refresh).mockRejectedValue(new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')));

    show(true);

    await vi.waitFor(() => expect(authStore.getState().lifecycle).toBe('anonymous'));
    expect(authApi.refresh).toHaveBeenCalledOnce();
  });

  it('is signed out when the browser holds the session of another account by now', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue({ ...authResponse(), user: replacementUser });

    show(true);

    await vi.waitFor(() => expect(authStore.getState().signedOutForAnotherAccount).toBe(true));
    expect(authStore.getState().accessToken).toBeNull();
  });

  it('stays as it is for somebody who is still signed in', async () => {
    const { sessionEpoch, identity } = authStore.getState();
    const lifecycles = new Set<string>();
    onTestFinished(authStore.subscribe((state) => lifecycles.add(state.lifecycle)));

    show(true);

    await vi.waitFor(() => expect(authStore.getState().accessToken).toBe('fresh-token'));
    expect([...lifecycles]).toEqual(['authenticated']);
    expect(authStore.getState()).toMatchObject({ sessionEpoch, identity });
    expect(authApi.refresh).toHaveBeenCalledOnce();
  });

  it('keeps its session when the server cannot be asked', async () => {
    vi.mocked(authApi.refresh).mockRejectedValue(new NetworkError());

    show(true);

    await vi.waitFor(() => expect(authApi.refresh).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(authStore.getState().accessToken).toBe('kept-in-memory');
  });

  it('leaves the new session alone when the news of an earlier sign-out comes late', async () => {
    // The account signed out and in again on another page. No Web Locks here: a refresh under way
    // would take the news for a sign-out that overlapped it, and revoke the new session.
    show(true);
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'parkio.signOutPending', newValue: `a-b-c ${user.id}` }),
    );

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(authStore.getState().lifecycle).toBe('anonymous');
    expect(authApi.refresh).not.toHaveBeenCalled();
    expect(authApi.logout).not.toHaveBeenCalled();
  });

  it('does not sign in again when another tab ends the session before it has asked', async () => {
    show(true);
    crossTab.emitRemoteDestruction();

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(authStore.getState().lifecycle).toBe('anonymous');
    expect(authApi.refresh).not.toHaveBeenCalled();
  });

  it('asks nothing on a page load, for a visitor, or once disposed', async () => {
    show(false);
    authStore.getState().clearSession();
    show(true);
    authStore.getState().setSession('another-session', user);
    show(true);
    authSession.dispose();
    show(true);

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(authApi.refresh).not.toHaveBeenCalled();
  });
});

/**
 * The hint of whether the browser's cookie holds a session only spares requests whose answer is
 * known. Wherever the answer is not known, the page load asks the server as it always did.
 */
describe('what a page load knows about the browser session', () => {
  afterEach(() => {
    delete (navigator as { locks?: LockManager }).locks;
  });

  /** A later page load: a new runtime over the same browser storage and cookie. */
  function nextPageLoad() {
    authSession.dispose();
    authStore = createAuthStore();
    authSession = createAuthSession({ authApi, authStore, crossTabSync: new FakeCrossTabSync() });
    setRefreshHandler(authSession.refreshThroughSdk);
    vi.mocked(authApi.csrf).mockClear();
    vi.mocked(authApi.refresh).mockClear();
  }

  /** Web Locks that grant the lock at once: no other tab holds it. */
  function installLocks() {
    const request = async (_name: string, optionsOrRun: unknown, run?: (lock: object) => unknown) =>
      (typeof optionsOrRun === 'function' ? optionsOrRun : run)?.({ name: _name });
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
  }

  function refuseRefresh() {
    vi.mocked(authApi.refresh).mockRejectedValue(
      new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')),
    );
  }

  it('asks again after a refused refresh that ran without the lock', async () => {
    refuseRefresh();
    await authSession.bootstrap('protected');

    nextPageLoad();

    await expect(authSession.bootstrap('protected')).resolves.toBe('anonymous');
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });

  it('asks again on every load when the browser blocks storage', async () => {
    installLocks();
    const blocked = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
    refuseRefresh();
    await authSession.bootstrap('protected');

    nextPageLoad();

    await expect(authSession.bootstrap('protected')).resolves.toBe('anonymous');
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });

  // A stale "no session" must not stay when a sign-in cannot record the new one.
  it('asks again when a sign-in could not be recorded', async () => {
    installLocks();
    refuseRefresh();
    await authSession.bootstrap('protected');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    authStore.getState().setSession('new-sign-in', user);
    vi.mocked(authApi.refresh).mockResolvedValue(authResponse());

    nextPageLoad();

    await expect(authSession.bootstrap('protected')).resolves.toBe('authenticated');
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });

  it('still restores after a refresh failed for a reason other than a missing session', async () => {
    installLocks();
    await authSession.bootstrap('protected');
    nextPageLoad();
    vi.mocked(authApi.refresh).mockRejectedValueOnce(new ForbiddenError(errorBody('FORBIDDEN')));
    await authSession.bootstrap('protected');

    nextPageLoad();

    await expect(authSession.bootstrap('protected')).resolves.toBe('authenticated');
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });

  // #767: the cookie is the other account's live session, so the browser still holds one.
  it('still restores after this tab signed out for the other account that now owns the cookie', async () => {
    installLocks();
    authStore.getState().setSession('access', user);
    vi.mocked(authApi.refresh).mockResolvedValueOnce({ ...authResponse(), user: replacementUser });
    await authSession.refreshThroughSdk();
    expect(authStore.getState().signedOutForAnotherAccount).toBe(true);

    nextPageLoad();

    await expect(authSession.bootstrap('protected')).resolves.toBe('authenticated');
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });

  // No token appears then, so the sign-in itself has to record the session.
  it('restores after a sign-in over a session this tab still held', async () => {
    installLocks();
    authStore.getState().setSession('access', user);
    // The server refuses another tab's refresh; that tab's sign-out does not reach this one.
    const otherTab = createAuthSession({
      authApi: {
        csrf: vi.fn(async () => 'csrf-test-value'),
        logout: vi.fn(),
        refresh: vi.fn(async () => {
          throw new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN'));
        }),
      },
      authStore: createAuthStore(),
      crossTabSync: new FakeCrossTabSync(),
    });
    await otherTab.refreshThroughSdk();
    otherTab.dispose();
    expect(authStore.getState().accessToken).toBe('access');

    await authSession.signIn(async () => authResponse('new-sign-in'));
    nextPageLoad();

    await expect(authSession.bootstrap('protected')).resolves.toBe('authenticated');
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });

  it('does not fetch the CSRF token again for a refresh later in the same page', async () => {
    installLocks();
    await authSession.bootstrap('protected');
    nextPageLoad();
    await authSession.bootstrap('protected');
    expect(authApi.csrf).toHaveBeenCalledTimes(1);

    await authSession.refreshThroughSdk();

    expect(authApi.csrf).toHaveBeenCalledTimes(1);
    expect(authApi.refresh).toHaveBeenCalledTimes(2);
  });
});
