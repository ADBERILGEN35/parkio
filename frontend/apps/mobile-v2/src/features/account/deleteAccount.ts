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
 * `sessionEnded`: the session was refused, so the app cannot ask whether the request arrived.
 */
export type AccountDeletionOutcome = 'started' | 'sessionEnded';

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
  return error.status >= 500 || (error.status === 401 && !isWrongPassword(error));
}

/**
 * Asks the server to delete the account, then leaves this device as a sign-out does. A refusal is
 * thrown while the session is still there.
 *
 * As with the password change, the push token is released first, while the session can authorize
 * that, and taken back after a refusal; and from the first step this is the person's own sign-out,
 * so a request refused in between does not add "your session ended".
 *
 * Returns whether the caller has to open the signed-out page: the main layout does that when it is
 * this function that signs out, but not when the session had ended before the answer came. An
 * answer that comes after another sign-in changes nothing.
 */
export async function deleteAccount(password: string): Promise<{ openOutcome: boolean }> {
  const release = useAuthStore.getState().beginUserSignOut();
  const { sessionGeneration } = useAuthStore.getState();
  const generationsSince = () => useAuthStore.getState().sessionGeneration - sessionGeneration;
  try {
    const released = hasPushRegistration();
    await unregisterPushToken();
    let outcome: AccountDeletionOutcome = 'started';
    try {
      await accountApi.requestDeletion({ password });
    } catch (error) {
      if (!isParkioApiError(error) || error.code !== 'ACCOUNT_ERASURE_IN_PROGRESS') {
        if (generationsSince() === 0) {
          if (released) void registerForPushNotifications();
          throw error;
        }
        outcome = 'sessionEnded';
      }
    }
    // More than one step: somebody has signed in since.
    if (generationsSince() > 1) return { openOutcome: false };
    recorded = { outcome, sessionGeneration };
    if (generationsSince() === 0) {
      await signOut();
      return { openOutcome: false };
    }
    if (outcome === 'started') await clearPerUserState();
    return { openOutcome: accountDeletionOutcome(useAuthStore.getState()) !== null };
  } finally {
    release();
  }
}
