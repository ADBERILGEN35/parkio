import { Linking } from 'react-native';

/**
 * The https pages the app claims as verified app links (android/app/src/appLinks and
 * plugins/withVerifiedAppLinks.js): e-mail verification, password reset and one spot. Their paths
 * match the app's own routes, so they open as they are. Any other https link that reaches the app
 * goes back to the browser, and the app opens on its start screen.
 */
const EXACT_PATHS = new Set(['/verify-email', '/reset-password']);
const SPOT_PATH = /^\/spots\/[A-Za-z0-9-]{1,64}$/;
/** Scheme, host, path and query of an absolute web link (the RN URL class has no pathname). */
const WEB_LINK = /^https?:\/\/[^/?#]+(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i;

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  if (!/^https?:\/\//i.test(path)) {
    // The app's own scheme and in-app paths are routed as before.
    return path;
  }
  const match = WEB_LINK.exec(path);
  const pathname = match?.[1] ?? '/';
  const query = match?.[2] ?? '';
  if (match && (EXACT_PATHS.has(pathname) || SPOT_PATH.test(pathname))) {
    return `${pathname}${query}`;
  }
  Linking.openURL(path).catch(() => undefined);
  return '/';
}
