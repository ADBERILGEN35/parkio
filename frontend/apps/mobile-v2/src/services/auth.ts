import { isRefreshInFlight, refreshSession } from '@parkio/api-client';
import type { AuthResponse } from '@parkio/types';
import { runRegisteredSessionQueryCleanup } from '@/data/sessionQueryCleanup';
import { clearPendingAuthGateIntent } from '@/features/auth/authGateIntents';
import { claimPerUserState, clearPerUserState } from '@/features/auth/perUserState';
import { forgetParkedCarCopy } from '@/features/parking/parkedCarCopy';
import { useAuthStore } from '@/state/authStore';
import { authApi } from './api';
import { clearAppErrors } from './appErrors';
import {
  resetProductAnalyticsIdentity,
} from './productAnalytics';
import { PersistenceError, getSecureStoreGeneration } from './secureStore';
import { tokenStorage } from './tokenStorage';

/**
 * Session lifecycle orchestration: cold-start restore, sign-in/out.
 * Components never touch tokenStorage directly — they call these.
 */

export class SessionPersistenceFailure extends Error {
  readonly causeCode: PersistenceError['code'];

  constructor(cause: PersistenceError) {
    super('session_persistence_failed');
    this.name = 'SessionPersistenceFailure';
    this.causeCode = cause.code;
  }
}

/**
 * The start picture waits at most this long for the refresh. A network that takes the request and
 * then hangs (a garage, a lift) would hold it for the whole 30 s of the api client (MB-13).
 */
export const START_REFRESH_WAIT_MS = 5_000;

/** The cold start could not read the keystore: a retry reads it again before refreshing. */
let storedSessionUnread = false;

/**
 * Cold-start session restore. Hydrates the keystore tokens into memory, then
 * rotates the refresh token via the shared single-flight coordinator.
 *
 * A transient failure (offline, timeout, 5xx, 429) keeps the stored session and
 * leaves the app in `restorePending` instead of looking signed out, where a new
 * sign-in would make a second session (#672). {@link retrySessionRestore} then
 * runs on reconnect, on return to the foreground, or on request. An answer that takes longer than
 * {@link START_REFRESH_WAIT_MS} leaves it pending too, and still counts when it comes.
 */
export async function bootstrapSession(): Promise<void> {
  let slow: ReturnType<typeof setTimeout> | undefined;
  try {
    // One failed keystore read is retried at once; if it keeps failing, the record is kept and
    // the restore stays pending like an offline one.
    let hydrated = await tokenStorage.hydrate();
    if (hydrated === 'unavailable') {
      hydrated = await tokenStorage.hydrate();
    }
    if (hydrated === 'unavailable') {
      console.warn('[auth] bootstrap could not read the stored session');
      storedSessionUnread = true;
      useAuthStore.getState().markRestorePending();
      return;
    }
    if (!tokenStorage.getRefreshToken()) {
      // Nobody is signed in: what an earlier sign-out could not remove goes now.
      void forgetParkedCarCopy();
      return;
    }
    slow = setTimeout(() => useAuthStore.getState().markRestorePending(), START_REFRESH_WAIT_MS);
    finishPendingRestore(await refreshSession());
  } catch (error) {
    console.warn('[auth] bootstrap failed', error instanceof Error ? error.name : 'error');
    if (tokenStorage.getRefreshToken()) {
      useAuthStore.getState().markRestorePending();
    }
  } finally {
    clearTimeout(slow);
    useAuthStore.getState().finishBootstrap();
  }
}

/** Nothing left to restore (e.g. the stored token is gone): show the signed-out app. */
function finishPendingRestore(accessToken: string | null): void {
  if (!accessToken && useAuthStore.getState().status === 'restorePending') {
    useAuthStore.getState().clearSession();
  }
}

let restoreAttempt: Promise<void> | null = null;

/**
 * Retries a pending cold-start restore. On success the refresh handler adopts the session; a
 * definite 401 signs out; another transient failure leaves the restore pending. Overlapping calls
 * share one attempt, and it does nothing unless a restore is pending.
 */
export function retrySessionRestore(): Promise<void> {
  if (useAuthStore.getState().status !== 'restorePending') {
    return Promise.resolve();
  }
  restoreAttempt ??= (async () => {
    try {
      if (storedSessionUnread) {
        const hydrated = await tokenStorage.hydrate();
        if (hydrated === 'unavailable') {
          return;
        }
        storedSessionUnread = false;
        if (hydrated === 'none' && useAuthStore.getState().status === 'restorePending') {
          useAuthStore.getState().clearSession();
          return;
        }
      }
      finishPendingRestore(await refreshOnceMore());
    } catch (error) {
      console.warn('[auth] session restore retry failed', error instanceof Error ? error.name : 'error');
    }
  })().finally(() => {
    restoreAttempt = null;
  });
  return restoreAttempt;
}

/**
 * The cold start's request may still wait for its answer, and its token works once: a second request
 * never runs beside it. This attempt joins it, and sends its own only when that one has failed.
 */
async function refreshOnceMore(): Promise<string | null> {
  const joined = isRefreshInFlight();
  try {
    return await refreshSession();
  } catch (error) {
    if (!joined || useAuthStore.getState().status !== 'restorePending') throw error;
    return refreshSession();
  }
}

/**
 * Persist a login/register response durably, then adopt the authenticated session.
 * If SecureStore write fails: no durable login, memory cleared, safe error thrown.
 */
export async function adoptSession(response: AuthResponse): Promise<void> {
  if (!response.accessToken || !response.refreshToken) {
    throw new SessionPersistenceFailure(
      new PersistenceError('corrupt_record', 'login_tokens_missing'),
    );
  }
  // Before the session is stored: another account's local state never meets this one (#685).
  await claimPerUserState(response.user.id);
  const expectedGeneration = getSecureStoreGeneration();
  const persisted = await tokenStorage.persistSession({
    accessToken: response.accessToken,
    refreshToken: response.refreshToken,
    userId: response.user.id,
    expectedGeneration,
  });
  if (!persisted.ok) {
    useAuthStore.getState().clearSession();
    clearPendingAuthGateIntent();
    throw new SessionPersistenceFailure(persisted.error);
  }
  useAuthStore.getState().setSession(response.user);
}

/**
 * Logout-all is waited for at most this long: the person is told whether it worked. The local
 * sign-out never depends on it, and the sign-out window (no "session ended" notice) closes when
 * the sign-out ends.
 */
export const SIGN_OUT_SERVER_CALL_LIMIT_MS = 8_000;

class ServerCallLimitReached extends Error {
  constructor() {
    super('server_call_limit_reached');
    this.name = 'ServerCallLimitReached';
  }
}

function withinServerCallLimit<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ServerCallLimitReached()), SIGN_OUT_SERVER_CALL_LIMIT_MS);
  });
  return Promise.race([call, limit]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export interface SignOutResult {
  /**
   * `allDevices` only: whether the server revoked every session of the user. When it did not,
   * this device is signed out all the same, and the caller tells the user that the other
   * devices may still be signed in.
   */
  readonly allDevicesRevoked: boolean;
}

/**
 * Terminal local logout wins over in-flight refresh/save.
 *
 * Order:
 * 0. `allDevices` only: server revoke of every session (logout-all), while the session is live
 * 1. invalidate persistence generation + clear in-memory tokens
 * 2. cancel + remove SESSION_PRIVATE queries
 * 3. clear AuthGate intents + UI session (anonymous)
 * 4. best-effort server revoke of this device's refresh token (unless step 0 revoked it); its
 *    answer changes nothing, so nobody waits for it
 * 5. await durable SecureStore clear
 */
export async function signOut(options?: { allDevices?: boolean }): Promise<SignOutResult> {
  // A request refused while this runs must not show "session ended" after the user's own sign-out.
  const release = useAuthStore.getState().beginUserSignOut();
  try {
    return await signOutSteps(options);
  } finally {
    release();
  }
}

async function signOutSteps(options?: { allDevices?: boolean }): Promise<SignOutResult> {
  // Logout-all is authorized by the access token, not the refresh token, so it must run before
  // the local clear: the api-client refreshes an expired access token once and retries.
  const allDevicesRevoked = options?.allDevices ? await revokeAllSessions() : false;
  const refreshToken = allDevicesRevoked ? null : tokenStorage.getRefreshToken();

  const durable = tokenStorage.clearDurable();
  await runRegisteredSessionQueryCleanup();
  await resetProductAnalyticsIdentity();
  // Share draft, recent searches, assistant destination: never left for the next account (#685).
  await clearPerUserState();
  await clearAppErrors();
  useAuthStore.getState().clearSession();
  clearPendingAuthGateIntent();

  if (refreshToken) void revokeThisDevice(refreshToken);

  const result = await durable;
  if (!result.ok) {
    console.warn('[auth] durable clear reported', result.error.code);
  }
  return { allDevicesRevoked };
}

/**
 * Not awaited by the sign-out: the start page shows at once, and a caller that went on only after a
 * slow answer took the person out of the sign-in form opened meanwhile (MB-27).
 */
async function revokeThisDevice(refreshToken: string): Promise<void> {
  try {
    await authApi.logout(refreshToken);
  } catch (error) {
    console.warn(
      '[auth] server-side logout failed (local sign-out already applied)',
      error instanceof Error ? error.name : 'error',
    );
  }
}

async function revokeAllSessions(): Promise<boolean> {
  try {
    await withinServerCallLimit(authApi.logoutAll());
    return true;
  } catch (error) {
    console.warn(
      '[auth] logout-all failed (signing out this device only)',
      error instanceof Error ? error.name : 'error',
    );
    return false;
  }
}
