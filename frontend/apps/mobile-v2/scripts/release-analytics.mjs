const VENDOR_ENABLED = 'EXPO_PUBLIC_PRODUCT_ANALYTICS_VENDOR_ENABLED';
const POSTHOG_KEY = 'EXPO_PUBLIC_POSTHOG_KEY';
const POSTHOG_HOST = 'EXPO_PUBLIC_POSTHOG_HOST';

/**
 * What a build with these values does with product analytics: `{ text }` for the log, or
 * `{ problem }` for values the app would read as "off" without a word. Never contains the key.
 */
export function analyticsState(env) {
  const enabled = env[VENDOR_ENABLED] ?? '';
  if (enabled !== '' && enabled !== 'true' && enabled !== 'false') {
    return { problem: `${VENDOR_ENABLED} must be "true" or "false" (or unset).` };
  }
  if (enabled !== 'true') return { text: 'off' };
  if (!env[POSTHOG_KEY]) return { problem: `${VENDOR_ENABLED} is "true", but ${POSTHOG_KEY} is not set.` };
  let host;
  try {
    host = new URL(env[POSTHOG_HOST] ?? '').host;
  } catch {
    host = '';
  }
  if (!host) return { problem: `${VENDOR_ENABLED} is "true", but ${POSTHOG_HOST} is not an address.` };
  return { text: `on (${host})` };
}
