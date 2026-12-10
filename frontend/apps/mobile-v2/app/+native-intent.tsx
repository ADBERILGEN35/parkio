import { Linking } from 'react-native';

/**
 * Routing of https links that open the app. The release build claims, as verified app links
 * (android/app/src/appLinks and plugins/withVerifiedAppLinks.js), exactly these paths of the web
 * host: `/verify-email`, `/reset-password` and everything under `/spots/`. iOS claims the same
 * paths in the web host's apple-app-site-association file.
 *
 * - A claimed link the app can show opens its screen.
 * - A claimed link the app cannot show (`/spots/`, `/spots/a/b`, a malformed id) opens the app's
 *   start screen. It is never handed to the system again: the system would give a claimed link
 *   straight back to the app, which would open it again, without end.
 * - Any other https link cannot be claimed by the app, so the system opens it in the browser.
 */
export const CLAIMED_EXACT_PATHS: readonly string[] = ['/verify-email', '/reset-password'];
export const CLAIMED_PATH_PREFIXES: readonly string[] = ['/spots/'];

/** Where a claimed link the app cannot show goes. */
export const UNMATCHED_APP_LINK_ROUTE = '/';

const SPOT_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** Scheme, host, path and query of an absolute web link (the RN URL class has no pathname). */
const WEB_LINK = /^https?:\/\/[^/?#]+(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i;

function decodePath(path: string): string | null {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

/**
 * Whether the system can hand this path to the app. Android and iOS match the decoded path, so a
 * percent-encoded path counts as what it decodes to.
 */
export function isClaimedAppLinkPath(decodedPath: string): boolean {
  return (
    CLAIMED_EXACT_PATHS.includes(decodedPath) ||
    CLAIMED_PATH_PREFIXES.some((prefix) => decodedPath.startsWith(prefix))
  );
}

/** The app route for a claimed path, or null when the app has no screen for it. */
function screenRoute(decodedPath: string, query: string): string | null {
  const path = decodedPath.length > 1 ? decodedPath.replace(/\/$/, '') : decodedPath;
  if (CLAIMED_EXACT_PATHS.includes(path)) return `${path}${query}`;
  const spot = /^\/spots\/([^/]+)$/.exec(path);
  if (spot && SPOT_ID.test(spot[1])) return `/spots/${spot[1]}`;
  return null;
}

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  if (!/^https?:\/\//i.test(path)) {
    // The app's own scheme and in-app paths are routed as before.
    return path;
  }
  const match = WEB_LINK.exec(path);
  const decoded = match ? decodePath(match[1] ?? '/') : null;
  if (decoded === null) {
    // Not a readable web link: whether the system would give it back to the app is unknown.
    return UNMATCHED_APP_LINK_ROUTE;
  }
  const route = screenRoute(decoded, match?.[2] ?? '');
  if (route) return route;
  if (isClaimedAppLinkPath(decoded)) {
    return UNMATCHED_APP_LINK_ROUTE;
  }
  Linking.openURL(path).catch(() => undefined);
  return UNMATCHED_APP_LINK_ROUTE;
}
