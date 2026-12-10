import fs from 'node:fs';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withVerifiedAppLinks = require('../../../plugins/withVerifiedAppLinks.js') as ((
  config: Record<string, unknown>,
  host?: string,
) => {
  android?: { intentFilters?: { autoVerify?: boolean; data: Record<string, string>[] }[] };
  ios?: { associatedDomains?: string[] };
}) & { APP_LINK_PATHS: Record<string, string>[] };

const baseConfig = { name: 'Parkio', slug: 'parkio-v2', android: {}, ios: {} };

/**
 * Verified app links claim exactly the pages the app shows, and only once the web host (which
 * serves the verification files) is given.
 */
describe('verified app links', () => {
  it('adds nothing while the host is not set', () => {
    expect(withVerifiedAppLinks(baseConfig, '')).toEqual(baseConfig);
    expect(withVerifiedAppLinks(baseConfig, undefined)).toEqual(baseConfig);
  });

  it('claims e-mail verification, password reset and the spot page on the given host', () => {
    const config = withVerifiedAppLinks(baseConfig, 'parkio.example');
    const filter = config.android?.intentFilters?.[0];
    expect(filter?.autoVerify).toBe(true);
    expect(filter?.data).toEqual([
      { scheme: 'https', host: 'parkio.example', path: '/verify-email' },
      { scheme: 'https', host: 'parkio.example', path: '/reset-password' },
      { scheme: 'https', host: 'parkio.example', pathPrefix: '/spots/' },
    ]);
    expect(config.ios?.associatedDomains).toEqual(['applinks:parkio.example']);
  });

  it('refuses a URL where a host name belongs', () => {
    expect(() => withVerifiedAppLinks(baseConfig, 'https://parkio.example/')).toThrow(/host name/);
  });

  it('matches the filter merged into the committed android release manifest', () => {
    const manifest = fs.readFileSync(
      path.join(__dirname, '../../../android/app/src/appLinks/AndroidManifest.xml'),
      'utf8',
    );
    const committed = [...manifest.matchAll(/android:(path|pathPrefix)="([^"]+)"/g)].map((m) => ({
      [m[1]!]: m[2],
    }));
    expect(committed).toEqual(withVerifiedAppLinks.APP_LINK_PATHS);
  });
});
