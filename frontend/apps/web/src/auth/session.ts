import {
  AccountNotActiveError,
  AccountNotVerifiedError,
  ForbiddenError,
  isParkioSdkError,
  refreshSession,
  UnauthorizedError,
  type AuthApi,
} from '@parkio/api-client';
import type { AuthResponse } from '@parkio/types';
import { resetProductAnalyticsIdentity } from '@/services/productAnalytics';
import type { AuthLifecycle, AuthState, AuthStore } from './auth-store';
import {
  createCrossTabSessionSync,
  type CrossTabSessionSync,
} from './crossTabSync';
import { clearPendingProfile, getPendingProfileFor, prunePendingProfile } from './pendingProfile';
import { forgetSessionHint, readSessionHint, writeSessionHint } from './sessionHint';

export interface LogoutResult {
  readonly backendSucceeded: boolean;
}

/**
 * How the page load's first route treats the session in the refresh cookie: `public` settles signed
 * out without a refresh; `public-restore` and `protected` restore it, through the same restore. A
 * protected route waits for it before it renders, and its restore keeps retrying after a transient
 * failure (#720). A public-restore route renders at once, and its restore gives up after
 * {@link PUBLIC_RESTORE_MAX_RETRIES} retries (see the route manifest's bootstrap).
 */
export type AuthBootstrapEntry = 'public' | 'public-restore' | 'protected';

export interface AuthSession {
  bootstrap(entry: AuthBootstrapEntry): Promise<AuthLifecycle>;
  /**
   * Retries the page load's restore that is waiting after a transient failure (#720) now, instead
   * of at its next scheduled attempt. Does nothing unless a restore is waiting.
   */
  retryRestore(): Promise<AuthLifecycle>;
  /**
   * Signs in with `login`, which sends the request that sets the new session's refresh cookie, and
   * adopts the session it answers with (#750). The sign-in takes its turn with every tab's refreshes
   * and sign-out revokes, so its cookie lands after theirs, and `login` runs when the turn comes.
   * `onWaiting` runs once when the turn does not come at once, so the form can say why it waits.
   * Resolves with the login's answer, adopted only when it carries an access token.
   *
   * When `signal` aborts before `login` runs, `login` never runs, and the sign-in rejects with the
   * abort reason (#768). A login that has gone out is not stopped: the server may already have set
   * its cookie, so the sign-in finishes and adopts its session.
   */
  signIn(
    login: () => Promise<AuthResponse>,
    options?: { readonly onWaiting?: () => void; readonly signal?: AbortSignal },
  ): Promise<AuthResponse>;
  /**
   * Changes whenever a session starts or ends in this tab: a sign-in, a restore into a tab that had
   * none, a sign-out. A refresh that only rotates the token keeps it. The SDK replays a request only
   * while it is the one the request was sent under (#777).
   */
  sessionGeneration(): number;
  refreshThroughSdk(): Promise<string | null>;
  handleSdkUnauthorized(): void;
  handleAccountNotActive(): void;
  /**
   * Ends this tab's session once the server has ended every session of its account (a password change
   * or reset, a sign-out of all devices). It is a sign-out like {@link logout}, in its turn: it drops
   * the cookie those answers leave in the browser and tells the account's other tabs, unless another
   * account has signed in on this browser since, whose cookie and tabs it leaves alone. A tab that
   * holds no session cannot tell whose the browser's is: it asks the server nothing and tells no tab.
   */
  destroyLocalSession(): void;
  /** `endedByServer`: the server had ended the account's sessions first, see {@link destroyLocalSession}. */
  logout(options?: { readonly endedByServer?: boolean }): Promise<LogoutResult>;
  dispose(): void;
}

/**
 * Set from the moment the user signs out until the server confirms it (#672). The refresh cookie
 * is HttpOnly, so only the server can revoke it: until it has, this browser never restores the
 * session on its own, on this visit or a later one, and retries the revoke instead. A new
 * sign-in ends it.
 *
 * It holds a value of the sign-out's own, and a revoke ends only the sign-out it was sent for: its
 * answer can arrive after a sign-in and a newer sign-out, whose flag must stay (#751). Any value
 * counts as pending, including the `'1'` that earlier versions stored.
 *
 * After a space it names the account that signed out, where the tab knew it. The revoke and every
 * retry of it pass that on, so they cannot end the session of an account that has signed in on this
 * browser since. There is room for one sign-out: one that takes the place of another account's names
 * none, and its revoke ends the browser's session whichever of the two it belongs to.
 *
 * It starts with `ended:` where the server had ended the account's sessions first: the account's other
 * tabs then keep what was typed in the share form, unless that was a press of "Sign out of all
 * devices", which tells them itself (lib/shareDraft).
 */
const SIGN_OUT_PENDING_KEY = 'parkio.signOutPending';

/** The pending sign-out's value, or null when none is pending (or storage cannot be read). */
function pendingSignOut(): string | null {
  try {
    return window.localStorage.getItem(SIGN_OUT_PENDING_KEY);
  } catch {
    return null;
  }
}

function isSignOutPending(): boolean {
  return pendingSignOut() !== null;
}

/** A value that no other sign-out has, in any tab or visit. */
function newSignOutValue(): string {
  // Not crypto.randomUUID: a page served over plain HTTP has none.
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join('-');
}

/** The account that a pending sign-out's value names, if any. */
function signedOutAccount(value: string | null): string | undefined {
  return value?.split(' ')[1];
}

/**
 * Marks a new sign-out, of `accountId`, pending. Returns its value, or null if the flag could not be
 * written.
 */
function markSignOutPending(accountId: string | undefined, endedByServer = false): string | null {
  const pending = pendingSignOut();
  const takesAnothersPlace = pending !== null && signedOutAccount(pending) !== accountId;
  const signOut = `${endedByServer ? 'ended:' : ''}${newSignOutValue()}`;
  const value = accountId && !takesAnothersPlace ? `${signOut} ${accountId}` : signOut;
  try {
    window.localStorage.setItem(SIGN_OUT_PENDING_KEY, value);
    return value;
  } catch {
    // Storage unavailable (private mode, blocked): the sign-out still applies to this page.
    return null;
  }
}

/**
 * Ends the pending sign-out `value`, unless a newer sign-out has taken its place or a sign-in has
 * ended it. Returns whether it was still pending: the server then confirmed this sign-out, and the
 * browser's cookie holds no session.
 */
function endSignOutPending(value: string | null): boolean {
  if (value === null) {
    return false;
  }
  try {
    if (window.localStorage.getItem(SIGN_OUT_PENDING_KEY) === value) {
      window.localStorage.removeItem(SIGN_OUT_PENDING_KEY);
      return true;
    }
  } catch {
    // Storage unavailable: there is no flag to end.
  }
  return false;
}

/** Ends the sign-out `value` that the server confirmed, and remembers that no session is left. */
function confirmSignOut(value: string | null) {
  if (endSignOutPending(value)) {
    writeSessionHint('none');
  }
}

/** Ends whichever sign-out is pending: a sign-in supersedes them all. */
function clearSignOutPending() {
  try {
    window.localStorage.removeItem(SIGN_OUT_PENDING_KEY);
  } catch {
    // Storage unavailable: there is no flag to clear.
  }
}

/**
 * The page load's restore that failed transiently is retried after this long, then after twice as
 * long each time, up to {@link RESTORE_RETRY_MAX_MS} (#720). The browser coming back online retries
 * it at once.
 */
const RESTORE_RETRY_BASE_MS = 2_000;
const RESTORE_RETRY_MAX_MS = 30_000;

/**
 * A public-restore entry's restore is retried at most this many times (after 2, 4 and 8 s, or as
 * soon as the browser is back online); then the page settles signed out and offers sign-in. Such a
 * page restores for anonymous visitors too, and each refresh spends the per-IP auth budget that
 * sign-in and registration share: an open tab must not refresh every 30 s for as long as an outage
 * or a 429 lasts. A protected entry keeps retrying: its page waits for the session.
 */
const PUBLIC_RESTORE_MAX_RETRIES = 3;

/**
 * A restore still running after this long shows the waiting state, with its retry and sign-out,
 * instead of the bare loading skeleton: the server may hang until the request times out, or
 * another tab's restore may hold the lock.
 */
const SLOW_RESTORE_MS = 5_000;

/**
 * The other tabs hear of a sign-out once the server has said that the browser's cookie held the
 * session of the account that signed out, and at the latest after this long.
 */
const SIGN_OUT_ANSWER_WAIT_MS = 5_000;

/**
 * Held by the tab whose refresh, sign-out or sign-in is using the browser's refresh cookie. The
 * cookie rotates on every refresh, and the server revokes the whole session when it sees a rotated
 * cookie again, so tabs that refresh at once (all retrying when the browser comes back online, say)
 * would sign each other out. And a sign-out that presents the cookie a refresh is rotating revokes
 * nothing, so the refresh's answer would leave a live cookie behind (#735). A sign-in takes its turn
 * as well, so its cookie lands after theirs (#750). With the lock the tabs take turns, and each
 * request presents the newest cookie.
 *
 * The lock has no time limit of its own, only its holders' requests do: each request times out after
 * 30 s. A holder may send more than one (a refresh may make the CSRF retry, then revoke for a pending
 * sign-out), and the holders queued ahead of a request add up. So the other tabs' refreshes, the
 * calls that wait for them and a sign-in can wait that long. That is still better than presenting
 * the same cookie twice, which the server answers by ending the session on every device.
 */
const RESTORE_LOCK = 'parkio.auth.restore';

const NO_TURN_YET = Symbol('no turn yet');

/** Throws the abort reason when `signal` has aborted, so `run` does not start. */
function throwIfCancelled(signal: AbortSignal | undefined) {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('The request was cancelled.', 'AbortError');
  }
}

/**
 * Runs `run` holding the lock; `run` learns whether it holds it (no Web Locks, or refused: not).
 * `onQueued` runs once when another request holds the lock, before this one waits for it.
 *
 * When `signal` aborts before `run` starts, even after the turn has come, `run` never starts, and
 * the call rejects with the abort reason. Once `run` has started, `signal` no longer stops it.
 */
async function oneTabAtATime<T>(
  run: (holdsLock: boolean) => Promise<T>,
  { onQueued, signal }: { readonly onQueued?: () => void; readonly signal?: AbortSignal } = {},
): Promise<T> {
  throwIfCancelled(signal);
  const locks = (typeof navigator === 'undefined' ? undefined : navigator.locks) as
    | LockManager
    | undefined;
  if (!locks) {
    return run(false);
  }
  let ran = false;
  try {
    if (onQueued) {
      // No signal here: a request with `ifAvailable` never waits, and the browser takes no signal
      // with it.
      const atOnce = await locks.request(RESTORE_LOCK, { ifAvailable: true }, (lock) => {
        if (!lock) {
          return NO_TURN_YET;
        }
        throwIfCancelled(signal);
        ran = true;
        return run(true);
      });
      if (atOnce !== NO_TURN_YET) {
        return atOnce as T;
      }
      throwIfCancelled(signal);
      onQueued();
    }
    const runHoldingLock = () => {
      // The browser ignores an abort once it grants the lock; until `run` starts, it still counts.
      throwIfCancelled(signal);
      ran = true;
      return run(true);
    };
    return await (signal
      ? locks.request(RESTORE_LOCK, { signal }, runHoldingLock)
      : locks.request(RESTORE_LOCK, runHoldingLock));
  } catch (error) {
    if (ran || signal?.aborted) {
      // Its own error, or a cancelled wait (#768): either way not a refused lock, so it never runs
      // without the lock.
      throw error;
    }
    // The browser refused the lock itself (e.g. an opaque origin): restore without it.
    return run(false);
  }
}

interface AuthSessionOptions {
  readonly authApi: Pick<AuthApi, 'csrf' | 'logout' | 'refresh'>;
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
  let pendingRevoke: Promise<boolean> | null = null;
  let preservedRefreshEpoch: number | null = null;
  let lastBroadcastEpoch: number | null = null;
  let restoreRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let slowRestoreTimer: ReturnType<typeof setTimeout> | null = null;
  let restoreRetries = 0;
  /** The entry of the page load's restore, which decides whether its retries end. */
  let restoreEntry: Exclude<AuthBootstrapEntry, 'public'> = 'protected';
  let disposed = false;
  /** Sessions that appeared in this tab: sign-ins, and restores. */
  let signIns = 0;
  /** See {@link AuthSession.sessionGeneration}. */
  let generation = 0;
  /** The value of `signIns` when the sign-out that `logoutPromise` belongs to began. */
  let logoutSignIns = -1;
  /**
   * Whether the visitor signed out of this tab's account, here or in another tab, until a session
   * starts here again. The browser's cookie can still hold another account's session then, which this
   * tab must not turn into.
   */
  let signedOutHere = false;
  /** The account this tab holds, or held last: the one that a sign-out here is for. */
  let accountId = authStore.getState().user?.id;
  /** Decides whether the other tabs hear of this tab's latest sign-out; only the first call counts. */
  let decideSignOutNews: ((tellOtherTabs: boolean) => void) | null = null;
  /**
   * Whether this page has been given the CSRF token: by a sign-in or a refresh, whose answers carry
   * it, or by fetching it. The client keeps it in memory, so a page load starts without it.
   */
  let csrfTokenHeld = false;

  const preserveCurrentSessionFromSdkTeardown = () => {
    preservedRefreshEpoch = authStore.getState().sessionEpoch;
  };

  const teardown = (
    broadcast: boolean,
    options?: Parameters<AuthState['clearSession']>[0],
  ): boolean => {
    const cleared = authStore.getState().clearSession(options);
    const currentEpoch = authStore.getState().sessionEpoch;
    if (broadcast && (cleared || lastBroadcastEpoch !== currentEpoch)) {
      crossTabSync.broadcastSessionDestruction();
      lastBroadcastEpoch = currentEpoch;
    }
    return cleared;
  };

  /**
   * Holds back the news of a sign-out for the other tabs until the server has said whether the
   * browser's cookie was the session of the account that signed out: another account may have signed
   * in in another tab since, and its tabs must not sign out. Without an answer they all do, when the
   * page goes away or the wait is over; unless a sign-in in another tab has ended the sign-out
   * meanwhile, since that session is a new one, or a newer sign-out brings its own news.
   */
  const holdSignOutNews = (signOut: string | null, sessionEnded: boolean) => {
    const signInsAtSignOut = signIns;
    const supersededElsewhere = () =>
      signIns === signInsAtSignOut &&
      signOut !== null &&
      pendingSignOut() !== signOut &&
      readSessionHint() === 'session';
    let decided = false;
    const decide = (tellOtherTabs: boolean) => {
      if (decided) {
        return;
      }
      decided = true;
      clearTimeout(timer);
      window.removeEventListener('pagehide', tell);
      if (tellOtherTabs && !supersededElsewhere()) {
        if (sessionEnded) {
          // The browser's session ended, so a pending registration profile goes, whoever owns it.
          clearPendingProfile();
        }
        crossTabSync.broadcastSessionDestruction();
      }
    };
    const tell = () => decide(true);
    const timer = setTimeout(tell, SIGN_OUT_ANSWER_WAIT_MS);
    window.addEventListener('pagehide', tell);
    return decide;
  };

  const unsubscribeRemoteSessionDestruction = crossTabSync.subscribe(() => {
    // Remote invalidation is terminal locally but is never echoed to other tabs.
    teardown(false, { endedElsewhere: true });
  });

  // The message above names no account, so it waits for the server's answer. The other tabs of the
  // account that signed out need not wait: the browser tells them of the pending sign-out, which names
  // it. They sign out whoever the cookie belongs to by now.
  const onStorage = (event: StorageEvent) => {
    if (event.key === SIGN_OUT_PENDING_KEY && accountId && signedOutAccount(event.newValue) === accountId) {
      signedOutHere = true;
      teardown(false, { endedElsewhere: true, browserMayHoldAnotherAccount: true });
    }
  };
  window.addEventListener('storage', onStorage);

  // Back or Forward can show a page that the browser kept whole, with its session in memory, and it
  // may have heard nothing of a sign-out meanwhile (RVW-5). Where the browser's storage tells of one,
  // the page signs out before it is painted. Otherwise it stays as it is and asks the server, whose
  // refusal ends the session.
  // It asks a moment later: the storage events of its absence arrive after this one. Without Web Locks
  // a refresh would take an old sign-out among them for one that overlaps it, and revoke the session
  // of somebody who has signed in again since.
  const onPageShow = (event: PageTransitionEvent) => {
    const { accessToken, user, sessionEpoch } = authStore.getState();
    if (!event.persisted || !(accessToken || user)) {
      return;
    }
    if (isSignOutPending() || readSessionHint() === 'none') {
      signedOutHere = true;
      teardown(false, { endedElsewhere: true, browserMayHoldAnotherAccount: true });
      return;
    }
    setTimeout(() => {
      if (!disposed && authStore.getState().sessionEpoch === sessionEpoch) {
        refreshSession().catch(() => undefined);
      }
    });
  };
  window.addEventListener('pageshow', onPageShow);

  /** True while the visitor's own sign-out clears this tab's state. */
  let ownSignOutClearing = false;

  // A session starts or ends: its token appears or goes, or another account's session replaces it.
  const unsubscribeGeneration = authStore.subscribe((state, previous) => {
    if (
      Boolean(state.accessToken) !== Boolean(previous.accessToken) ||
      (state.user?.id ?? null) !== (previous.user?.id ?? null)
    ) {
      generation += 1;
    }
    accountId = state.user?.id ?? accountId;
    // An account leaves the tab, however its session ended: the next one must not continue its
    // analytics session. Also when the store holds no user for it: a restricted session, or the
    // visitor's own sign-out while the restore is still pending. Once per leave: the cleared
    // state is anonymous, and a clear of an anonymous tab changes nothing.
    const accountLeft = previous.user
      ? state.user?.id !== previous.user.id
      : state.lifecycle === 'anonymous' &&
        previous.lifecycle !== 'anonymous' &&
        (previous.lifecycle === 'account-restricted' || ownSignOutClearing);
    if (accountLeft) {
      resetProductAnalyticsIdentity().catch(() => undefined);
    }
  });

  // While a sign-out is pending nothing restores a session, so a session that appears is a new
  // sign-in: it ends the pending sign-out.
  const unsubscribeSignIn = authStore.subscribe((state, previous) => {
    if (state.accessToken && !previous.accessToken) {
      signIns += 1;
      signedOutHere = false;
      clearSignOutPending();
      csrfTokenHeld = true;
      writeSessionHint('session');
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

  /** The page load's restore (protected or public-restore entry): one attempt at a time, shared by every caller. */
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
    bootstrapPromise = refreshSession()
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
            if (
              restoreEntry === 'public-restore' &&
              restoreRetries >= PUBLIC_RESTORE_MAX_RETRIES
            ) {
              // A public page stops here and offers sign-in. Not a sign-out: other tabs keep theirs.
              authStore.getState().endBootstrap();
              return;
            }
            authStore.getState().markRestorePending(true);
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

  /**
   * Revokes the cookie in the browser for a pending sign-out. Call it only while holding the lock.
   * Resolves with whether no sign-out is pending any more because the server kept the cookie: it is
   * the live session of an account other than the one that signed out.
   */
  const retryPendingRevoke = (): Promise<boolean> => {
    // It ends only the sign-out it is sent for: a newer one may be pending when it answers (#751).
    const signOut = pendingSignOut();
    pendingRevoke ??= authApi
      .logout(undefined, { expectedUserId: signedOutAccount(signOut) })
      .then(
        ({ revoked }) => {
          if (revoked) {
            confirmSignOut(signOut);
            return false;
          }
          endSignOutPending(signOut);
          return !isSignOutPending();
        },
        (error: unknown) => {
          if (error instanceof UnauthorizedError) {
            // The cookie no longer holds a session: nothing is left to revoke.
            confirmSignOut(signOut);
          }
          return false;
        },
      )
      .finally(() => {
        pendingRevoke = null;
      });
    return pendingRevoke;
  };

  /**
   * Whether a session of an account other than `userId` began in this tab since the session
   * generation was `generationAtStart`. A change of identity within a session (provisioning, a role)
   * moves the epoch, but no session began then (#777).
   */
  const anotherAccountSignedInSince = (generationAtStart: number, userId: string) => {
    const state = authStore.getState();
    return (
      generation !== generationAtStart &&
      Boolean(state.accessToken) &&
      state.user !== null &&
      state.user.id !== userId
    );
  };

  /** Whether this tab's session ended (signed out, here or by another tab) after `epoch`. */
  const signedOutSince = (epoch: number) => {
    const state = authStore.getState();
    return state.sessionEpoch !== epoch && !state.accessToken;
  };

  /** A refresh, run while this tab holds the lock that every tab's refreshes and sign-outs share. */
  const refreshHoldingLock = async (
    epochAtStart: number,
    generationAtStart: number,
    holdsLock: boolean,
  ): Promise<string | null> => {
    if (authStore.getState().signedOutForAnotherAccount) {
      // The browser's cookie is another account's, and this tab signed out for it (#767). It stays
      // out until a session starts here again, a sign-in: a refresh now could only turn it into
      // that account. A later 401 of a request still under way with the old account's token would
      // otherwise refresh again, adopt the other account and replay the request as it. The store
      // keeps the reason, and a page load starts without it.
      preserveCurrentSessionFromSdkTeardown();
      return null;
    }
    if (authStore.getState().sessionEpoch !== epochAtStart) {
      // This tab settled or changed its session while it waited for the lock (a sign-out here or in
      // another tab, say). A refresh now could only sign it back in.
      preserveCurrentSessionFromSdkTeardown();
      return null;
    }

    if (isSignOutPending() && !(await retryPendingRevoke())) {
      // The user signed out and the server had not confirmed it: revoke, never restore. Only a cookie
      // that turned out to be another account's session goes on to be refreshed, for that account.
      return null;
    }
    if (signedOutHere || authStore.getState().sessionEpoch !== epochAtStart) {
      // The visitor signed out in this tab, and what the cookie holds now is not theirs. Or the tab's
      // session changed during the revoke above.
      preserveCurrentSessionFromSdkTeardown();
      return null;
    }
    const accountAtStart = authStore.getState().user?.id;

    try {
      if (!csrfTokenHeld && readSessionHint() === 'session') {
        // The server refuses a refresh that presents the cookie without the CSRF token, and the
        // client would fetch the token only then. Where a session is expected, fetch it first. A
        // failure changes nothing: the refresh goes out as it did before.
        csrfTokenHeld = await authApi.csrf().then(
          () => true,
          () => false,
        );
      }
      const result = await authApi.refresh();
      if (!result.accessToken) {
        throw new Error('Refresh response did not include an access token.');
      }
      // A sign-out, here or in another tab, overlapped this refresh, and the answer just put a newly
      // rotated cookie in the browser: revoke it, and keep the sign-out pending until that is
      // confirmed. Without the lock, the sign-out's revoke may have gone out before this answer and
      // been confirmed already, with the cookie this refresh rotated, which revokes nothing (#735).
      // Under the lock every revoke waits its turn, so a sign-out that is no longer pending was
      // ended by a sign-in, whose session must be left alone.
      const signOut = pendingSignOut();
      if (signOut !== null || (!holdsLock && signedOutSince(epochAtStart))) {
        // The pending sign-out can be another account's by now, while the cookie is this tab's again,
        // whose own sign-out is over: both have to end. A tab that was only told of the other
        // account's sign-out keeps its cookie.
        const pendingForAnother = ![undefined, result.user.id].includes(signedOutAccount(signOut));
        if (signOut === null || (signedOutHere && result.user.id === accountAtStart && pendingForAnother)) {
          markSignOutPending(accountAtStart);
        }
        // Where the sign-out was another account's, the refreshed session goes on below.
        if (!(await retryPendingRevoke())) {
          if (authStore.getState().sessionEpoch !== epochAtStart) {
            preserveCurrentSessionFromSdkTeardown();
          }
          return null;
        }
      }
      if (anotherAccountSignedInSince(generationAtStart, result.user.id)) {
        // Another account signed in while this refresh was in flight, and the answer just put this
        // refresh's account's cookie in place of the new one (#750). That happens only where the
        // sign-in could not take its turn (no Web Locks). Revoke the cookie, and keep that pending
        // until it is confirmed: the new session then ends at its next refresh, instead of turning
        // into the other account.
        markSignOutPending(result.user.id);
        await retryPendingRevoke();
        preserveCurrentSessionFromSdkTeardown();
        return null;
      }

      const heldUser = authStore.getState().user;
      if (heldUser && heldUser.id !== result.user.id) {
        // The browser's refresh cookie holds another account's session now: that account signed in
        // in another tab (#767). This tab must not turn into it silently, since anything still open
        // here (a half-filled form, say) would go out as that account. It signs out instead, and stays
        // out until the visitor signs in again. Only here: the cookie is that other tab's live
        // session, so it is not revoked, and no other tab is told to sign out. A pending registration
        // profile stays too, unless it is this account's: it may be the other account's.
        teardown(false, { forAnotherAccount: true });
        preserveCurrentSessionFromSdkTeardown();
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
        // The server refused to renew the session for a reason other than the account (D-P15): a
        // CSRF check that failed again after the SDK's one retry, an origin or an edge rule. Every
        // call would now fail as expired, so a session this tab holds ends here, and the sign-in
        // page says it could not be renewed. Nothing is revoked and no other tab is told: the cookie
        // may still hold the session, for a page load or another tab to renew. A page load's restore
        // only settles signed out, as before.
        const state = authStore.getState();
        if (state.accessToken || state.user) {
          teardown(false, { renewalRefused: true });
        }
        preserveCurrentSessionFromSdkTeardown();
        return null;
      }
      if (!(error instanceof UnauthorizedError)) {
        // Offline, timeout, 5xx, 429: the refresh cookie may still be valid. Keep this
        // session and the other tabs' (#672). The SDK fails the call that needed the refresh
        // with this error, and the next call refreshes again.
        throw error;
      }

      // The server holds no session for this browser's cookie. Without the lock another tab's
      // sign-in may have set a new cookie since this refresh went out, so nothing is known.
      if (holdsLock) {
        writeSessionHint('none');
      } else {
        forgetSessionHint();
      }
      teardown(true, { endedElsewhere: true });
      return null;
    }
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

      if (readSessionHint() === 'none' && !isSignOutPending()) {
        // The server has said that this browser holds no session, and no sign-in has followed: a
        // refresh could only be answered 401. A pending sign-out still goes on to retry its revoke.
        authStore.getState().endBootstrap();
        return Promise.resolve(authStore.getState().lifecycle);
      }

      restoreEntry = entry;
      return restore();
    },

    retryRestore() {
      if (!authStore.getState().restorePending) {
        return Promise.resolve(authStore.getState().lifecycle);
      }
      return restore();
    },

    signIn(login, { onWaiting, signal } = {}) {
      return oneTabAtATime(
        async () => {
          const result = await login();
          // Adopted before the turn ends: a revoke queued for an earlier sign-out then sees the
          // sign-in and skips, instead of presenting the new session's cookie.
          if (result.accessToken) {
            authStore.getState().setSession(result.accessToken, result.user);
            // A sign-in starts a session, even over one this tab already had (#777).
            generation += 1;
            // No token appears over a session this tab still held, so it is recorded here too: the
            // server may have refused another tab's refresh since.
            writeSessionHint('session');
          }
          return result;
        },
        { onQueued: onWaiting, signal },
      );
    },

    sessionGeneration() {
      return generation;
    },

    refreshThroughSdk() {
      const epochAtStart = authStore.getState().sessionEpoch;
      const generationAtStart = generation;
      preservedRefreshEpoch = null;
      return oneTabAtATime((holdsLock) =>
        refreshHoldingLock(epochAtStart, generationAtStart, holdsLock),
      );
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
      const { accessToken, user } = authStore.getState();
      if (accessToken || user) {
        void session.logout({ endedByServer: true });
      } else {
        teardown(false);
      }
    },

    logout({ endedByServer } = {}) {
      const state = authStore.getState();
      if (
        state.lifecycle === 'anonymous' &&
        !state.bootstrapPending &&
        !state.accessToken &&
        !state.user
      ) {
        return Promise.resolve(Object.freeze({ backendSucceeded: true }));
      }

      // A sign-out after a newer sign-in is a sign-out of its own: joining the earlier one would
      // leave the new session in place, since the sign-in superseded that one's revoke (#735).
      if (logoutPromise && logoutSignIns === signIns) {
        return logoutPromise;
      }
      const signInsAtSignOut = signIns;
      logoutSignIns = signIns;
      const signingOut: Promise<LogoutResult> = (async () => {
        // Before the request: a tab closed while it waits or is in flight must not restore the
        // session.
        const signOut = markSignOutPending(accountId, endedByServer);
        const expectedUserId = signOut === null ? accountId : signedOutAccount(signOut);
        signedOutHere = true;
        // An earlier sign-out's news does not wait for this one's answer.
        decideSignOutNews?.(true);
        // Invalidate synchronously so an already in-flight refresh cannot win the race.
        ownSignOutClearing = true;
        try {
          // A sign-out that names no account ends the browser's session whoever it belongs to: the
          // other tabs hear of it at once.
          teardown(!expectedUserId, { browserMayHoldAnotherAccount: Boolean(expectedUserId) });
        } finally {
          ownSignOutClearing = false;
        }
        const decideNews = expectedUserId
          ? holdSignOutNews(signOut, Boolean(state.accessToken || state.user))
          : () => undefined;
        decideSignOutNews = decideNews;
        // The news of this sign-out is decided here, not by a late 401 of a request still under way.
        lastBroadcastEpoch = authStore.getState().sessionEpoch;
        try {
          // The revoke takes its turn with every tab's refreshes, so it presents the newest refresh
          // cookie: one in flight may be rotating the cookie this tab holds now (#735).
          const revoked = await oneTabAtATime(async () => {
            // While it waited, a sign-in here or in another tab may have ended this sign-out, and
            // its revoke would then present the new session's cookie. Or a refresh revoked the
            // cookie for it already, or a newer sign-out took its place and revokes it next. Where
            // the flag could not be written, only a sign-in in this tab can tell.
            if (signIns !== signInsAtSignOut || (signOut !== null && pendingSignOut() !== signOut)) {
              return false;
            }
            const { revoked } = await authApi.logout(undefined, { expectedUserId });
            if (!revoked) {
              // The cookie is the live session of another account, which signed in in another tab
              // since: the server kept it, and only this tab signs out.
              decideNews(false);
              endSignOutPending(signOut);
            }
            return revoked;
          });
          // Only this sign-out ends: its answer may arrive after a newer one (#751).
          if (revoked) {
            confirmSignOut(signOut);
          }
          return Object.freeze({ backendSucceeded: true });
        } catch (error) {
          if (error instanceof UnauthorizedError) {
            // No refresh cookie, or one the server no longer accepts (e.g. after a refused
            // login): there is no session to revoke, so the sign-out is complete.
            confirmSignOut(signOut);
            return Object.freeze({ backendSucceeded: true });
          }
          return Object.freeze({ backendSucceeded: false });
        } finally {
          decideNews(true);
        }
      })().finally(() => {
        if (logoutPromise === signingOut) {
          logoutPromise = null;
        }
      });
      logoutPromise = signingOut;
      return signingOut;
    },

    dispose() {
      disposed = true;
      decideSignOutNews?.(true);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', onPageShow);
      unsubscribeRemoteSessionDestruction();
      unsubscribeGeneration();
      unsubscribeSignIn();
      unsubscribeRestoreSettled();
      stopRestoreRetries();
      clearSlowRestoreTimer();
      crossTabSync.dispose();
    },
  };

  return Object.freeze(session);
}
