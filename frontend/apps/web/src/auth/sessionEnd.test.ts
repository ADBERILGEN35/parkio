import {
  ForbiddenError,
  ServerError,
  setRefreshHandler,
  UnauthorizedError,
  type AuthApi,
} from '@parkio/api-client';
import type { AuthResponse, User } from '@parkio/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetProductAnalyticsIdentity } from '@/services/productAnalytics';
import { createAuthStore, type AuthStore } from './auth-store';
import type { CrossTabSessionSync } from './crossTabSync';
import { createAuthSession, type AuthSession } from './session';

vi.mock('@/services/productAnalytics', () => ({
  resetProductAnalyticsIdentity: vi.fn(async () => undefined),
}));

const user: User = {
  id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
  email: 'tester@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};

const otherUser: User = { ...user, id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91', email: 'other@parkio.dev' };

function authResponse(who: User = user): AuthResponse {
  return {
    accessToken: 'fresh-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2026-07-23T12:00:00Z',
    refreshTokenExpiresAt: '2026-08-23T12:00:00Z',
    user: who,
  };
}

function errorBody(code: string) {
  return { code, message: code, traceId: 'trace-session-end', timestamp: '2026-07-23T10:00:00Z' };
}

class FakeCrossTabSync implements CrossTabSessionSync {
  readonly broadcastSessionDestruction = vi.fn();
  readonly dispose = vi.fn();
  private readonly listeners = new Set<(userId: string | null) => void>();

  subscribe(listener: (userId: string | null) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** `userId` is the account the message names; null for none, as an older build sends. */
  emitRemoteDestruction(userId: string | null = null) {
    this.listeners.forEach((listener) => listener(userId));
  }
}

let authStore: AuthStore;
let authApi: Pick<AuthApi, 'csrf' | 'logout' | 'refresh'>;
let crossTab: FakeCrossTabSync;
let authSession: AuthSession;

beforeEach(() => {
  localStorage.clear();
  authStore = createAuthStore();
  authApi = {
    csrf: vi.fn(async () => 'csrf-test-value'),
    logout: vi.fn(async () => undefined),
    refresh: vi.fn(async () => authResponse()),
  };
  crossTab = new FakeCrossTabSync();
  authSession = createAuthSession({ authApi, authStore, crossTabSync: crossTab });
  setRefreshHandler(authSession.refreshThroughSdk);
  vi.mocked(resetProductAnalyticsIdentity).mockClear();
});

afterEach(() => {
  authSession.dispose();
  setRefreshHandler(null);
});

describe('why a session ended', () => {
  it('records that the server ended a session this tab held', async () => {
    authStore.getState().setSession('stale-token', user);
    vi.mocked(authApi.refresh).mockRejectedValueOnce(
      new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')),
    );

    await authSession.refreshThroughSdk();

    expect(authStore.getState()).toMatchObject({ lifecycle: 'anonymous', sessionEndedElsewhere: true });
  });

  // D-P15 (WAUTH-09).
  it('records that the server refused to renew a session this tab held', async () => {
    authStore.getState().setSession('valid-token', user);
    vi.mocked(authApi.refresh).mockRejectedValueOnce(new ForbiddenError(errorBody('FORBIDDEN')));

    await authSession.refreshThroughSdk();

    expect(authStore.getState()).toMatchObject({
      lifecycle: 'anonymous',
      sessionRenewalRefused: true,
      sessionEndedElsewhere: false,
    });
  });

  it('forgets a refused renewal once a session starts, or once the sign-in page has said it', async () => {
    authStore.getState().setSession('valid-token', user);
    vi.mocked(authApi.refresh).mockRejectedValueOnce(new ForbiddenError(errorBody('FORBIDDEN')));
    await authSession.refreshThroughSdk();
    authStore.getState().setSession('access-2', user);
    expect(authStore.getState().sessionRenewalRefused).toBe(false);

    vi.mocked(authApi.refresh).mockRejectedValueOnce(new ForbiddenError(errorBody('FORBIDDEN')));
    await authSession.refreshThroughSdk();
    expect(authStore.getState().sessionRenewalRefused).toBe(true);
    authStore.getState().sessionEndNoticeShown();
    expect(authStore.getState().sessionRenewalRefused).toBe(false);
  });

  it('records a sign-out that another tab sent', () => {
    authStore.getState().setSession('access', user);

    crossTab.emitRemoteDestruction();

    expect(authStore.getState().sessionEndedElsewhere).toBe(true);
  });

  it('records nothing for a page load that finds no session', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(
      new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')),
    );

    await authSession.bootstrap('protected');

    expect(authStore.getState()).toMatchObject({ lifecycle: 'anonymous', sessionEndedElsewhere: false });
  });

  it("records nothing for the user's own sign-out, and a new session clears the record", async () => {
    authStore.getState().setSession('access', user);
    crossTab.emitRemoteDestruction();
    authStore.getState().setSession('access-2', user);
    expect(authStore.getState().sessionEndedElsewhere).toBe(false);

    await authSession.logout();

    expect(authStore.getState().sessionEndedElsewhere).toBe(false);
  });
});

describe('the analytics identity', () => {
  it.each([
    ['a sign-out from another tab', async () => crossTab.emitRemoteDestruction()],
    ["the user's own sign-out", async () => void (await authSession.logout())],
    ['a 401 on a request', async () => authSession.handleSdkUnauthorized()],
    [
      'a refresh the server refuses',
      async () => {
        vi.mocked(authApi.refresh).mockRejectedValueOnce(
          new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')),
        );
        await authSession.refreshThroughSdk();
      },
    ],
  ])('is reset once when a signed-in account leaves the tab through %s', async (_how, end) => {
    authStore.getState().setSession('access', user);
    expect(resetProductAnalyticsIdentity).not.toHaveBeenCalled();

    await end();

    expect(authStore.getState().lifecycle).toBe('anonymous');
    expect(resetProductAnalyticsIdentity).toHaveBeenCalledTimes(1);
  });

  it('is reset once when a restricted session the store holds no user for is signed out', async () => {
    authStore.getState().markAccountRestricted('ACCOUNT_NOT_ACTIVE');
    expect(authStore.getState()).toMatchObject({ lifecycle: 'account-restricted', user: null });

    await authSession.logout();

    expect(resetProductAnalyticsIdentity).toHaveBeenCalledTimes(1);
  });

  it('is reset once when the visitor signs out while the restore is still pending', async () => {
    let refuse: (error: Error) => void = () => undefined;
    vi.mocked(authApi.refresh).mockReturnValueOnce(
      new Promise<AuthResponse>((_resolve, reject) => {
        refuse = reject;
      }),
    );
    const restoring = authSession.bootstrap('protected');
    expect(authStore.getState()).toMatchObject({ lifecycle: 'bootstrapping', user: null });

    const signingOut = authSession.logout();
    try {
      expect(authStore.getState().lifecycle).toBe('anonymous');
      expect(resetProductAnalyticsIdentity).toHaveBeenCalledTimes(1);
    } finally {
      // The restore holds the refresh lock until it is answered; the later tests need it.
      refuse(new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')));
      await restoring;
      await signingOut;
    }
    expect(resetProductAnalyticsIdentity).toHaveBeenCalledTimes(1);
  });

  it('is kept when a page load finds no session', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(
      new UnauthorizedError(errorBody('INVALID_REFRESH_TOKEN')),
    );

    await authSession.bootstrap('protected');

    expect(authStore.getState().lifecycle).toBe('anonymous');
    expect(resetProductAnalyticsIdentity).not.toHaveBeenCalled();
  });

  it('is reset when another account signs in over the session', () => {
    authStore.getState().setSession('access', user);

    authStore.getState().setSession('access-2', otherUser);

    expect(resetProductAnalyticsIdentity).toHaveBeenCalledTimes(1);
  });

  it('is kept when a session is restored into the tab or only rotates its token', async () => {
    await authSession.bootstrap('protected');
    authStore.getState().setSession('access-2', user);

    expect(resetProductAnalyticsIdentity).not.toHaveBeenCalled();
  });
});

describe('a slow cold-start restore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('is told apart from a failed one', async () => {
    let answer: (value: AuthResponse) => void = () => undefined;
    vi.mocked(authApi.refresh).mockReturnValueOnce(
      new Promise<AuthResponse>((resolve) => {
        answer = resolve;
      }),
    );
    const restoring = authSession.bootstrap('protected');

    await vi.advanceTimersByTimeAsync(5_000);
    expect(authStore.getState()).toMatchObject({ restorePending: true, restoreFailed: false });

    answer(authResponse());
    await expect(restoring).resolves.toBe('authenticated');
  });

  it('is marked failed once a transient failure makes it wait for a retry', async () => {
    vi.mocked(authApi.refresh).mockRejectedValueOnce(
      new ServerError(503, errorBody('SERVICE_UNAVAILABLE')),
    );

    await authSession.bootstrap('protected');

    expect(authStore.getState()).toMatchObject({ restorePending: true, restoreFailed: true });
  });
});
