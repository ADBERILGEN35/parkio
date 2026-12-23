const VENDOR_ENABLED = 'EXPO_PUBLIC_PRODUCT_ANALYTICS_VENDOR_ENABLED';
const POSTHOG_KEY = 'EXPO_PUBLIC_POSTHOG_KEY';
const POSTHOG_HOST = 'EXPO_PUBLIC_POSTHOG_HOST';
const TEST_SINK = 'EXPO_PUBLIC_PRODUCT_ANALYTICS_ALLOW_TEST_SINK';
/** The app drops every event without a word for another key (product-analytics, posthogHttp.ts). */
const PROJECT_KEY = /^phc_[A-Za-z0-9]+$/;

/**
 * What a build with these values does with product analytics: `text` for the log and `handOn` for
 * the bundler, or `problem` for values the app would read as "off" without a word. The switches are
 * handed on even when off: Expo fills a name that is not set from .env.local or .env.production.
 * Never contains the key.
 */
export function analyticsState(env) {
  const enabled = env[VENDOR_ENABLED] ?? '';
  if (enabled !== '' && enabled !== 'true' && enabled !== 'false') {
    return { problem: `${VENDOR_ENABLED} must be "true" or "false" (or unset).` };
  }
  if (env[TEST_SINK] === 'true') return { problem: `${TEST_SINK} is for local tests, not for a release build.` };
  const handOn = { [VENDOR_ENABLED]: enabled === 'true' ? 'true' : 'false', [TEST_SINK]: 'false' };
  if (enabled !== 'true') return { text: 'off', handOn };
  if (!PROJECT_KEY.test((env[POSTHOG_KEY] ?? '').trim())) {
    return { problem: `${VENDOR_ENABLED} is "true", but ${POSTHOG_KEY} is not a project key (phc_...).` };
  }
  let host = '';
  try {
    const url = new URL(env[POSTHOG_HOST] ?? '');
    if (url.protocol === 'https:') host = url.host;
  } catch {
    // Reported below.
  }
  if (!host) return { problem: `${VENDOR_ENABLED} is "true", but ${POSTHOG_HOST} is not an https address.` };
  return { text: `on (${host})`, handOn };
}
