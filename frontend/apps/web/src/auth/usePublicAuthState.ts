import { useAuthStore } from './store';

/**
 * What a public page can say about who is signed in (#811).
 * - `restoring`: the page load's restore is running. Offer neither sign-in nor the app: a signed-in
 *   visitor must not see "Sign in" flash, nor an anonymous one the way into the app.
 * - `signed-in`: offer the app.
 * - `signed-out`: offer sign-in. This includes a restore that waits for the server (slow, offline,
 *   5xx: #720), so the visitor is never left without a way to sign in; if that restore succeeds
 *   later, the page turns to `signed-in`.
 */
export type PublicAuthState = 'restoring' | 'signed-in' | 'signed-out';

export function usePublicAuthState(): PublicAuthState {
  return useAuthStore((state) => {
    if (state.isAuthenticated) {
      return 'signed-in';
    }
    const restoring = state.bootstrapPending || state.lifecycle === 'bootstrapping';
    return restoring && !state.restorePending ? 'restoring' : 'signed-out';
  });
}
