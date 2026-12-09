/**
 * Whether this browser's refresh cookie holds a session, as far as the app has seen. The cookie is
 * HttpOnly, so a page load cannot look: it asks the server with a refresh. The hint lets it ask
 * without a request that is bound to be refused, or not ask at all:
 * - `session`: the cookie holds one. The load fetches the CSRF token first, since the server
 *   refuses a refresh without it.
 * - `none`: it holds none. The load settles signed out without a refresh, which could only be
 *   answered 401.
 * - nothing stored (a first visit, cleared or blocked storage): not known, and the load refreshes.
 *
 * The hint only shapes that first exchange. It holds no secret and signs nobody in: the server
 * still decides every refresh.
 */
const SESSION_HINT_KEY = 'parkio.sessionHint';

export type SessionHint = 'session' | 'none';

export function readSessionHint(): SessionHint | null {
  try {
    const value = window.localStorage.getItem(SESSION_HINT_KEY);
    return value === 'session' || value === 'none' ? value : null;
  } catch {
    return null;
  }
}

export function writeSessionHint(hint: SessionHint): void {
  try {
    window.localStorage.setItem(SESSION_HINT_KEY, hint);
  } catch {
    // A hint that cannot be replaced must not stay: a stale `none` would hide a session.
    forgetSessionHint();
  }
}

export function forgetSessionHint(): void {
  try {
    window.localStorage.removeItem(SESSION_HINT_KEY);
  } catch {
    // Storage is blocked, so no hint can be read either.
  }
}
