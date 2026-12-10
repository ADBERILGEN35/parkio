import { Linking } from 'react-native';
import {
  CLAIMED_EXACT_PATHS,
  CLAIMED_PATH_PREFIXES,
  UNMATCHED_APP_LINK_ROUTE,
  redirectSystemPath,
} from '../../../app/+native-intent';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { APP_LINK_PATHS } = require('../../../plugins/withVerifiedAppLinks.js') as {
  APP_LINK_PATHS: { path?: string; pathPrefix?: string }[];
};

/**
 * What the system would hand to the app: the claim of the intent filter / associated domain,
 * matched on the decoded path as Android and iOS do. Written from the plugin's list, not from the
 * router, so that the two are checked against each other.
 */
function filterClaims(url: string): boolean {
  const raw = /^https?:\/\/[^/?#]+(\/[^?#]*)?/i.exec(url)?.[1] ?? '/';
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return true;
  }
  return APP_LINK_PATHS.some((entry) =>
    entry.path !== undefined ? decoded === entry.path : decoded.startsWith(entry.pathPrefix ?? '\0'),
  );
}

const HOST = 'https://parkio.example';

/** Every path shape the filter claims, including the awkward ones. */
const CLAIMED_SHAPES = [
  '/verify-email?token=abc-123',
  '/reset-password?token=abc-123',
  '/spots/7f0c6a52-0d7e-4c55-9a1e-2f4b8c1d9e00',
  '/spots/7f0c6a52/',
  '/spots/spot_1',
  '/spots/',
  '/spots/a/b',
  '/spots/a%2Fb',
  '/spots/%E0%A4%A',
  `/spots/${'a'.repeat(200)}`,
  '/spots/a%20b',
  '/spots/..',
  '/verify-%65mail?token=abc',
];

describe('verified app link routing', () => {
  let openURL: jest.SpyInstance;

  beforeEach(() => {
    openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  });

  afterEach(() => {
    openURL.mockRestore();
  });

  const route = (path: string) => redirectSystemPath({ path, initial: true });

  it('claims the same paths as the intent filter and the iOS plugin', () => {
    expect(APP_LINK_PATHS).toEqual([
      ...CLAIMED_EXACT_PATHS.map((path) => ({ path })),
      ...CLAIMED_PATH_PREFIXES.map((pathPrefix) => ({ pathPrefix })),
    ]);
  });

  it('opens e-mail verification and password reset with their token', () => {
    expect(route(`${HOST}/verify-email?token=abc-123`)).toBe('/verify-email?token=abc-123');
    expect(route(`${HOST}/reset-password?token=abc-123`)).toBe('/reset-password?token=abc-123');
    expect(openURL).not.toHaveBeenCalled();
  });

  it('opens a spot page on the spot screen, with or without a trailing slash', () => {
    expect(route(`${HOST}/spots/7f0c6a52-0d7e-4c55-9a1e-2f4b8c1d9e00`)).toBe(
      '/spots/7f0c6a52-0d7e-4c55-9a1e-2f4b8c1d9e00',
    );
    expect(route(`${HOST}/spots/7f0c6a52/`)).toBe('/spots/7f0c6a52');
    expect(route(`${HOST}/spots/spot_1`)).toBe('/spots/spot_1');
  });

  it.each(CLAIMED_SHAPES)('sends claimed %s to a screen or the start screen, never back to the system', (shape) => {
    const url = `${HOST}${shape}`;
    expect(filterClaims(url)).toBe(true);
    const target = route(url);
    expect(target.startsWith('/')).toBe(true);
    expect(openURL).not.toHaveBeenCalled();
  });

  it('sends claimed paths without a screen to the start screen', () => {
    for (const shape of ['/spots/', '/spots/a/b', '/spots/a%2Fb', '/spots/%E0%A4%A', `/spots/${'a'.repeat(200)}`]) {
      expect(route(`${HOST}${shape}`)).toBe(UNMATCHED_APP_LINK_ROUTE);
    }
  });

  it('hands only unclaimed pages to the browser', () => {
    const unclaimed = [`${HOST}/admin/users`, `${HOST}/`, `${HOST}/spots`, `${HOST}/verify-email/x`];
    for (const url of unclaimed) {
      expect(route(url)).toBe(UNMATCHED_APP_LINK_ROUTE);
    }
    expect(openURL).toHaveBeenCalledTimes(unclaimed.length);
    for (const [url] of openURL.mock.calls) {
      expect(filterClaims(url as string)).toBe(false);
    }
  });

  it('leaves the app scheme and in-app paths as they were', () => {
    expect(route('parkio-v2://verify-email?token=abc')).toBe('parkio-v2://verify-email?token=abc');
    expect(route('/map')).toBe('/map');
    expect(openURL).not.toHaveBeenCalled();
  });
});
