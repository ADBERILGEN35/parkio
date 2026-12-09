import i18n from 'i18next';
import { showWarning } from '@/lib/toast';
import type { AuthSession } from './session';

export interface PerformedLogout {
  /** Settles once the server has answered the revoke, after any warning about it. */
  readonly confirmed: Promise<void>;
}

/**
 * Signs this tab out, and tells other tabs to sign out too. RoutePolicyBoundary redirects to /login
 * once the session is gone.
 *
 * Resolves as soon as the tab is signed out, so the caller's next steps (a toast, the way to
 * sign-in) do not wait for the server: its revoke of the cookie-backed refresh token can wait for a
 * refresh in flight in any tab (#735). A warning follows if the server could not confirm it.
 */
export async function performLogout(authSession: AuthSession): Promise<PerformedLogout> {
  // The analytics identity is reset by the session itself when the account leaves the tab.
  // `logout()` clears this tab's session before it returns; only the revoke is still pending.
  const confirmed = authSession.logout().then((result) => {
    if (!result.backendSucceeded) {
      showWarning(i18n.t('auth:signOut.offline'));
    }
  });
  return { confirmed };
}
