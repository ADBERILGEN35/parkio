import {
  CancellationError,
  NetworkError,
  TimeoutError,
  isParkioApiError,
} from '@parkio/api-client';
import { clearPerUserState } from '@/features/auth/perUserState';
import { accountApi } from '@/services/api';
import { signOut } from '@/services/auth';
import {
  hasPushRegistration,
  registerForPushNotifications,
  unregisterPushToken,
} from '@/services/pushNotifications';
import { useAuthStore } from '@/state/authStore';

/**
 * `started`: the server has the request and has ended every session of the account.
 * `probablyStarted`: no answer came to the request, and then the server refused the session. A
 * deletion ends the sessions, so that is the likely reason.
 */
export type AccountDeletionOutcome = 'started' | 'probablyStarted';

let recorded: { outcome: AccountDeletionOutcome; sessionGeneration: number } | null = null;

/**
 * What the signed-out page says about the deletion, or null. It is kept in memory only, and holds
 * for the one sign-out it belongs to: the next sign-in changes the generation, so neither another
 * account nor a link to the page sees it.
 */
export function accountDeletionOutcome(session: {
  status: string;
  sessionGeneration: number;
}): AccountDeletionOutcome | null {
  return recorded !== null &&
    session.status === 'anonymous' &&
    session.sessionGeneration === recorded.sessionGeneration + 1
    ? recorded.outcome
    : null;
}

/** The session (by generation) whose deletion request got no answer. */
let unanswered: number | null = null;
let stopUnansweredWatch: (() => void) | null = null;

/**
 * After a request without an answer, any request of the app can be the first to learn that the
 * session is gone. That is then what became of the deletion, not "your session ended". A sign-out
 * by the person gives no reason and ends the watch. So does a refresh that succeeds: a deletion
 * revokes the refresh tokens when it starts, so none has started.
 */
function rememberUnanswered(sessionGeneration: number): void {
  unanswered = sessionGeneration;
  stopUnansweredWatch?.();
  // Only a refresh replaces the user within a session.
  const { user } = useAuthStore.getState();
  stopUnansweredWatch = useAuthStore.subscribe((state) => {
    const refreshed = state.sessionGeneration === sessionGeneration && state.user !== user;
    if (state.sessionGeneration === sessionGeneration && !refreshed) return;
    stopUnansweredWatch?.();
    stopUnansweredWatch = null;
    if (refreshed) {
      unanswered = null;
      return;
    }
    if (state.status !== 'anonymous' || state.sessionEndReason === null) return;
    recorded = { outcome: 'probablyStarted', sessionGeneration };
    state.consumeSessionEndReason();
    void clearPerUserState();
  });
}

/** auth-service's code for a wrong password here; an older release answers with the sign-in code. */
const WRONG_PASSWORD_CODES = new Set(['CURRENT_PASSWORD_INCORRECT', 'INVALID_CREDENTIALS']);

export function isWrongPassword(error: unknown): boolean {
  return isParkioApiError(error) && WRONG_PASSWORD_CODES.has(error.code);
}

/** Whether the error leaves open that the server took the request: then nothing may be claimed. */
export function isDeletionUnknown(error: unknown): boolean {
  if (
    !isParkioApiError(error) ||
    error instanceof NetworkError ||
    error instanceof TimeoutError ||
    error instanceof CancellationError
  ) {
    return true;
  }
  // CONFLICT: another request for the same account was being handled at that moment.
  return (
    error.status >= 500 ||
    error.code === 'CONFLICT' ||
    (error.status === 401 && !isWrongPassword(error))
  );
}

/**
 * Asks the server to delete the account, then leaves this device as a sign-out does. A refusal is
 * thrown while the session is still there.
 *
 * As with the password change, the push token is released first, while the session can authorize
 * that, and taken back after a refusal (after no answer, only when the app comes back to the
 * foreground: the account may be gone); and from the first step this is the person's own sign-out,
 * so a request refused in between does not add "your session ended".
 *
 * Returns the page the caller has to open, if any: the main layout opens the signed-out page when
 * it is this function that signs out, but not when the session had ended before the answer came.
 * An answer that comes after another sign-in changes nothing.
 */
export async function deleteAccount(
  password: string,
): Promise<{ open: '/(auth)/account-deletion' | '/(auth)/login' | null }> {
  const release = useAuthStore.getState().beginUserSignOut();
  const { sessionGeneration } = useAuthStore.getState();
  const generationsSince = () => useAuthStore.getState().sessionGeneration - sessionGeneration;
  try {
    const released = hasPushRegistration();
    await unregisterPushToken();
    // Null: this session never asked for a deletion that may have arrived.
    let outcome: AccountDeletionOutcome | null =
      unanswered === sessionGeneration ? 'probablyStarted' : null;
    // The session can have ended during the push step: the password never goes out under another.
    if (generationsSince() === 0) {
      try {
        await accountApi.requestDeletion({ password });
        outcome = 'started';
      } catch (error) {
        const unknown = isDeletionUnknown(error);
        if (isParkioApiError(error) && error.code === 'ACCOUNT_ERASURE_IN_PROGRESS') {
          outcome = 'started';
        } else if (generationsSince() === 0) {
          if (unknown) rememberUnanswered(sessionGeneration);
          else if (released) void registerForPushNotifications();
          throw error;
        } else if (unknown && !(isParkioApiError(error) && error.status === 401)) {
          outcome = 'probablyStarted';
        }
      }
    }
    // More than one step: somebody has signed in since.
    if (generationsSince() > 1) return { open: null };
    if (outcome === null) {
      // Refused before anything was asked: an ordinary end of the session, and sign-in says so.
      useAuthStore.setState({ sessionEndReason: 'expired' });
      return { open: '/(auth)/login' };
    }
    recorded = { outcome, sessionGeneration };
    if (generationsSince() === 0) {
      await signOut();
      return { open: null };
    }
    await clearPerUserState();
    return {
      open: accountDeletionOutcome(useAuthStore.getState()) ? '/(auth)/account-deletion' : null,
    };
  } finally {
    release();
  }
}
