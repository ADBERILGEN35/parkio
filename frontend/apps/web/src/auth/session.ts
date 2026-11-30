import {
  AccountNotActiveError,
  AccountNotVerifiedError,
  ForbiddenError,
  isParkioSdkError,
  refreshSession,
  UnauthorizedError,
  type AuthApi,
} from '@parkio/api-client';
import type { AuthLifecycle, AuthStore } from './auth-store';
import {
  createCrossTabSessionSync,
  type CrossTabSessionSync,
} from './crossTabSync';
import { getPendingProfileFor, prunePendingProfile } from './pendingProfile';

export interface LogoutResult {
  readonly backendSucceeded: boolean;
}

export type AuthBootstrapEntry = 'public' | 'protected';

export interface AuthSession {
  bootstrap(entry: AuthBootstrapEntry): Promise<AuthLifecycle>;
  /**
   * Retries a protected entry's restore that is waiting after a transient failure (#720) now,
   * instead of at its next scheduled attempt. Does nothing unless a restore is waiting.
   */
  retryRestore(): Promise<AuthLifecycle>;
  refreshThroughSdk(): Promise<string | null>;
  handleSdkUnauthorized(): void;
  handleAccountNotActive(): void;
  destroyLocalSession(): boolean;
  logout(): Promise<LogoutResult>;
  dispose(): void;
}

/**
 * Set from the moment the user signs out until the server confirms it (#672). The refresh cookie
 * is HttpOnly, so only the server can revoke it: until it has, this browser never restores the
 * session on its own, on this visit or a later one, and retries the revoke instead. A new
 * sign-in ends it.
 */
const SIGN_OUT_PENDING_KEY = 'parkio.signOutPending';

function isSignOutPending(): boolean {
  try {
    return window.localStorage.getItem(SIGN_OUT_PENDING_KEY) === '1';
  } catch {
    return false;
  }
}

function setSignOutPending(pending: boolean): void {
  try {
    if (pending) {
      window.localStorage.setItem(SIGN_OUT_PENDING_KEY, '1');
    } else {
      window.localStorage.removeItem(SIGN_OUT_PENDING_KEY);
    }
  } catch {
    // Storage unavailable (private mode, blocked): the sign-out still applies to this page.
  }
}

/**
 * A protected entry's restore that failed transiently is retried after this long, then after twice
 * as long each time, up to {@link RESTORE_RETRY_MAX_MS} (#720). The browser coming back online
 * retries it at once.
 */
const RESTORE_RETRY_BASE_MS = 2_000;
const RESTORE_RETRY_MAX_MS = 30_000;

/**
 * A restore still running after this long shows the waiting state, with its retry and sign-out,
 * instead of the bare loading skeleton: the server may hang until the request times out, or
 * another tab's restore may hold the lock.
 */
const SLOW_RESTORE_MS = 5_000;

/**
 * Held by the tab whose restore is talking to the server. The refresh cookie rotates on every
 * refresh, and the server revokes the whole session when it sees a rotated cookie again, so tabs
 * that restore at once (all retrying when the browser comes back online, say) would sign each other
 * out. With the lock they restore one after another, each with the latest cookie.
 */
const RESTORE_LOCK = 'parkio.auth.restore';

async function oneTabAtATime<T>(run: () => Promise<T>): Promise<T> {
  const locks = (typeof navigator === 'undefined' ? undefined : navigator.locks) as
    | LockManager
    | undefined;
  if (!locks) {
    return run();
  }
  let ran = false;
  try {
    return await locks.request(RESTORE_LOCK, () => {
      ran = true;
      return run();
    });
  } catch (error) {
    if (ran) {
      throw error;
    }
    // The browser refused the lock itself (e.g. an opaque origin): restore without it.
    return run();
  }
}

interface AuthSessionOptions {
  readonly authApi: Pick<AuthApi, 'logout' | 'refresh'>;
  readonly authStore: AuthStore;
  readonly crossTabSync?: CrossTabSessionSync;
}

/**
 * Owns the authentication lifecycle for one Web application runtime. HTTP refresh
 * execution and single-flight coordination remain exclusively in the SDK.
 */
export function createAuthSession({
  authApi,
  authStore,
  crossTabSync = createCrossTabSessionSync(),
}: AuthSessionOptions): AuthSession {
  let bootstrapPromise: Promise<AuthLifecycle> | null = null;
  let logoutPromise: Promise<LogoutResult> | null = null;
  let pendingRevoke: Promise<void> | null = null;
  let preservedRefreshEpoch: number | null = null;
  let lastBroadcastEpoch: number | null = null;
  let restoreRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let slowRestoreTimer: ReturnType<typeof setTimeout> | null = null;
  let restoreRetries = 0;
  let disposed = false;

  const preserveCurrentSessionFromSdkTeardown = () => {
    preservedRefreshEpoch = authStore.getState().sessionEpoch;
  };

  const teardown = (broadcast: boolean): boolean => {
    const cleared = authStore.getState().clearSession();
    const currentEpoch = authStore.getState().sessionEpoch;
    if (broadcast && (cleared || lastBroadcastEpoch !== currentEpoch)) {
      crossTabSync.broadcastSessionDestruction();
      lastBroadcastEpoch = currentEpoch;
    }
    return cleared;
  };

  const unsubscribeRemoteSessionDestruction = crossTabSync.subscribe(() => {
    // Remote invalidation is terminal locally but is never echoed to other tabs.
    teardown(false);
  });

  // While a sign-out is pending nothing restores a session, so a session that appears is a new
  // sign-in: it ends the pending sign-out.
  const unsubscribeSignIn = authStore.subscribe((state, previous) => {
    if (state.accessToken && !previous.accessToken) {
      setSignOutPending(false);
    }
  });

  const retryRestoreWhenOnline = () => {
    void session.retryRestore();
  };

  const cancelScheduledRestore = () => {
    if (restoreRetryTimer !== null) {
      clearTimeout(restoreRetryTimer);
      restoreRetryTimer = null;
    }
  };

  const clearSlowRestoreTimer = () => {
    if (slowRestoreTimer !== null) {
      clearTimeout(slowRestoreTimer);
      slowRestoreTimer = null;
    }
  };

  const stopRestoreRetries = () => {
    cancelScheduledRestore();
    restoreRetries = 0;
    window.removeEventListener('online', retryRestoreWhenOnline);
  };

  const scheduleRestoreRetry = () => {
    if (disposed) {
      return;
    }
    const wait = Math.min(RESTORE_RETRY_BASE_MS * 2 ** restoreRetries, RESTORE_RETRY_MAX_MS);
    restoreRetries += 1;
    restoreRetryTimer = setTimeout(() => {
      restoreRetryTimer = null;
      void session.retryRestore();
    }, wait);
    window.addEventListener('online', retryRestoreWhenOnline);
  };

  // Whatever settles the bootstrap ends the wait: the restore itself, a sign-in, or a sign-out
  // here or in another tab.
  const unsubscribeRestoreSettled = authStore.subscribe((state, previous) => {
    if (previous.restorePending && !state.restorePending) {
      stopRestoreRetries();
    }
  });

  const isBootstrapping = () => {
    const state = authStore.getState();
    return state.bootstrapPending || state.lifecycle === 'bootstrapping';
  };

  /** The protected entry's restore: one attempt at a time, shared by every caller. */
  const restore = (): Promise<AuthLifecycle> => {
    if (bootstrapPromise) {
      return bootstrapPromise;
    }
    // This attempt replaces the one scheduled after the previous failure.
    cancelScheduledRestore();
    if (!disposed && !authStore.getState().restorePending) {
      slowRestoreTimer = setTimeout(() => {
        slowRestoreTimer = null;
        authStore.getState().markRestorePending();
      }, SLOW_RESTORE_MS);
    }
    // The tab may settle while it waits for the lock (a sign-out here or in another tab). The
    // restore then has nothing left to do: a refresh could sign the tab back in.
    bootstrapPromise = oneTabAtATime(() => (isBootstrapping() ? refreshSession() : Promise.resolve(null)))
      .then(
        () => {
          authStore.getState().endBootstrap();
        },
        (error: unknown) => {
          // Offline, timeout, 5xx, 429: the refresh cookie may still hold the session, and a
          // retry can restore it (#720). So the restore waits and is retried, instead of sending
          // the visitor to sign-in. A definite 401 never gets here: refreshThroughSdk ends the
          // session for it. Any other failure (another 4xx, a malformed response) would only
          // repeat, so it settles as before.
          if (isBootstrapping() && isParkioSdkError(error) && error.retryable) {
            authStore.getState().markRestorePending();
            scheduleRestoreRetry();
            return;
          }
          authStore.getState().endBootstrap();
        },
      )
      .then(() => authStore.getState().lifecycle)
      .finally(() => {
        clearSlowRestoreTimer();
        bootstrapPromise = null;
      });
    return bootstrapPromise;
  };

  const retryPendingRevoke = (): Promise<void> => {
    pendingRevoke ??= authApi
      .logout()
      .then(
        () => setSignOutPending(false),
        (error: unknown) => {
          if (error instanceof UnauthorizedError) {
            // The cookie no longer holds a session: nothing is left to revoke.
            setSignOutPending(false);
          }
        },
      )
      .finally(() => {
        pendingRevoke = null;
      });
    return pendingRevoke;
  };

  const session: AuthSession = {
    bootstrap(entry) {
      const state = authStore.getState();
      if (!state.bootstrapPending && state.lifecycle !== 'bootstrapping') {
        return Promise.resolve(state.lifecycle);
      }
      // Once per page load, signed in or not: an expired pending registration profile goes (#688).
      prunePendingProfile();

      if (entry === 'public') {
        authStore.getState().endBootstrap();
        return Promise.resolve(authStore.getState().lifecycle);
      }

      return restore();
    },

    retryRestore() {
      if (!authStore.getState().restorePending) {
        return Promise.resolve(authStore.getState().lifecycle);
      }
      return restore();
    },

    async refreshThroughSdk() {
      const epochAtStart = authStore.getState().sessionEpoch;
      preservedRefreshEpoch = null;

      if (isSignOutPending()) {
        // The user signed out and the server has not confirmed it: revoke, never restore.
        await retryPendingRevoke();
        return null;
      }

      try {
        const result = await authApi.refresh();
        if (!result.accessToken) {
          throw new Error('Refresh response did not include an access token.');
        }
        if (isSignOutPending()) {
          if (authStore.getState().sessionEpoch !== epochAtStart) {
            // This tab signed out meanwhile, and its own logout is revoking the cookie.
            preserveCurrentSessionFromSdkTeardown();
            return null;
          }
          // Another tab signed out while this refresh was in flight: revoke the cookie it just
          // rotated instead of restoring the session.
          await retryPendingRevoke();
          return null;
        }

        const restored = authStore
          .getState()
          .restoreSession(epochAtStart, result.accessToken, result.user);
        if (!restored) {
          preserveCurrentSessionFromSdkTeardown();
          return null;
        }
        if (getPendingProfileFor(result.user.id)) {
          authStore.getState().beginProvisioning();
        }
        return result.accessToken;
      } catch (error) {
        if (authStore.getState().sessionEpoch !== epochAtStart) {
          preserveCurrentSessionFromSdkTeardown();
          return null;
        }

        if (error instanceof AccountNotActiveError) {
          authStore.getState().markAccountRestricted('ACCOUNT_NOT_ACTIVE');
          preserveCurrentSessionFromSdkTeardown();
          return null;
        }
        if (error instanceof AccountNotVerifiedError) {
          authStore.getState().markAccountRestricted('ACCOUNT_NOT_VERIFIED');
          preserveCurrentSessionFromSdkTeardown();
          return null;
        }
        if (error instanceof ForbiddenError) {
          // Authorization failure does not invalidate an otherwise valid session.
          preserveCurrentSessionFromSdkTeardown();
          return null;
        }
        if (!(error instanceof UnauthorizedError)) {
          // Offline, timeout, 5xx, 429: the refresh cookie may still be valid. Keep this
          // session and the other tabs' (#672). The SDK fails the call that needed the refresh
          // with this error, and the next call refreshes again.
          throw error;
        }

        teardown(true);
        return null;
      }
    },

    handleSdkUnauthorized() {
      if (
        preservedRefreshEpoch !== null &&
        authStore.getState().sessionEpoch >= preservedRefreshEpoch
      ) {
        return;
      }
      teardown(true);
    },

    handleAccountNotActive() {
      authStore.getState().markAccountRestricted('ACCOUNT_NOT_ACTIVE');
    },

    destroyLocalSession() {
      return teardown(true);
    },

    logout() {
      const state = authStore.getState();
      if (
        state.lifecycle === 'anonymous' &&
        !state.bootstrapPending &&
        !state.accessToken &&
        !state.user
      ) {
        return Promise.resolve(Object.freeze({ backendSucceeded: true }));
      }

      logoutPromise ??= (async () => {
        // Before the request: a tab closed while it is in flight must not restore the session.
        setSignOutPending(true);
        let backendLogout: Promise<void>;
        try {
          backendLogout = authApi.logout();
        } catch {
          teardown(true);
          return Object.freeze({ backendSucceeded: false });
        }

        // Invalidate synchronously so an already in-flight refresh cannot win the race.
        teardown(true);
        try {
          await backendLogout;
          setSignOutPending(false);
          return Object.freeze({ backendSucceeded: true });
        } catch (error) {
          if (error instanceof UnauthorizedError) {
            // No refresh cookie, or one the server no longer accepts (e.g. after a refused
            // login): there is no session to revoke, so the sign-out is complete.
            setSignOutPending(false);
            return Object.freeze({ backendSucceeded: true });
          }
          return Object.freeze({ backendSucceeded: false });
        }
      })().finally(() => {
        logoutPromise = null;
      });
      return logoutPromise;
    },

    dispose() {
      disposed = true;
      unsubscribeRemoteSessionDestruction();
      unsubscribeSignIn();
      unsubscribeRestoreSettled();
      stopRestoreRetries();
      clearSlowRestoreTimer();
      crossTabSync.dispose();
    },
  };

  return Object.freeze(session);
}
