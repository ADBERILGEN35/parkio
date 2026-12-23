import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { getRoutePath, ROUTE_IDS } from '@/routing/route-manifest';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = resolve(appDir, 'scripts/render-app-links.mjs');
const mobileDir = resolve(appDir, '../mobile-v2');
const dockerfile = readFileSync(resolve(appDir, 'Dockerfile'), 'utf8').replace(/\r\n/g, '\n');
const nginxConfig = readFileSync(resolve(appDir, 'nginx.conf'), 'utf8').replace(/\r\n/g, '\n');

// Obviously fake identity values: never a real fingerprint or team id.
const FAKE_FINGERPRINT = Array.from({ length: 32 }, (_, index) => (index % 2 === 0 ? 'AA' : 'BB')).join(':');
const OTHER_FAKE_FINGERPRINT = Array.from({ length: 32 }, () => 'CC').join(':');
const FAKE_TEAM_ID = 'AAAAAAAAAA';

const outDirs: string[] = [];
afterEach(() => {
  for (const dir of outDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Runs the generator as the image build does; returns its exit code and the files it wrote. */
function render(env: Record<string, string>) {
  const out = join(mkdtempSync(join(tmpdir(), 'parkio-app-links-')), '.well-known');
  outDirs.push(dirname(out));
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('PARKIO_')),
  ) as Record<string, string>;
  const result = spawnSync(process.execPath, [script, '--out', out], { env: { ...clean, ...env }, encoding: 'utf8' });
  const files = existsSync(out)
    ? Object.fromEntries(readdirSync(out).map((name) => [name, readFileSync(join(out, name), 'utf8')]))
    : {};
  return { status: result.status, output: `${result.stdout}${result.stderr}`, files };
}

/** Body of the `location <selector> { ... }` block, or undefined when the config has none. */
function locationBody(selector: string): string | undefined {
  const start = nginxConfig.indexOf(`location ${selector} {`);
  if (start < 0) return undefined;
  const open = nginxConfig.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < nginxConfig.length; index += 1) {
    if (nginxConfig[index] === '{') depth += 1;
    if (nginxConfig[index] === '}') {
      depth -= 1;
      if (depth === 0) return nginxConfig.slice(open + 1, index);
    }
  }
  return undefined;
}

describe('verified app links in the web image', () => {
  it('writes no file without identity values, so both paths stay 404', () => {
    const result = render({});
    expect(result.status).toBe(0);
    expect(result.files).toEqual({});
    expect(render({ PARKIO_ANDROID_CERT_SHA256: ' ', PARKIO_APPLE_TEAM_ID: '' }).files).toEqual({});
  });

  it('writes assetlinks.json for the Android fingerprint(s) only', () => {
    const result = render({ PARKIO_ANDROID_CERT_SHA256: `${FAKE_FINGERPRINT.toLowerCase()}, ${OTHER_FAKE_FINGERPRINT}` });
    expect(result.status).toBe(0);
    expect(Object.keys(result.files)).toEqual(['assetlinks.json']);
    expect(JSON.parse(result.files['assetlinks.json'])).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'dev.parkio.mobilev2',
          sha256_cert_fingerprints: [FAKE_FINGERPRINT, OTHER_FAKE_FINGERPRINT],
        },
      },
    ]);
  });

  it('writes apple-app-site-association for the team id only, with exactly the three app paths', () => {
    const result = render({ PARKIO_APPLE_TEAM_ID: FAKE_TEAM_ID });
    expect(result.status).toBe(0);
    expect(Object.keys(result.files)).toEqual(['apple-app-site-association']);
    expect(JSON.parse(result.files['apple-app-site-association'])).toEqual({
      applinks: {
        details: [
          {
            appIDs: [`${FAKE_TEAM_ID}.dev.parkio.mobilev2`],
            components: [{ '/': '/verify-email' }, { '/': '/reset-password' }, { '/': '/spots/*' }],
          },
        ],
      },
    });
  });

  it.each([
    [{ PARKIO_ANDROID_CERT_SHA256: 'AA:BB' }],
    [{ PARKIO_ANDROID_CERT_SHA256: `${FAKE_FINGERPRINT}:CC` }],
    [{ PARKIO_ANDROID_CERT_SHA256: FAKE_FINGERPRINT.replace(/:/g, '') }],
    [{ PARKIO_APPLE_TEAM_ID: 'short' }],
    [{ PARKIO_APPLE_TEAM_ID: 'aaaaaaaaaa' }],
    [{ PARKIO_ANDROID_CERT_SHA256: FAKE_FINGERPRINT, PARKIO_ANDROID_PACKAGE: 'not a package' }],
    [{ PARKIO_APPLE_TEAM_ID: FAKE_TEAM_ID, PARKIO_IOS_BUNDLE_ID: 'nodots' }],
  ])('stops the build for a malformed value %j instead of publishing an unverifiable claim', (env) => {
    const result = render(env);
    expect(result.status).toBe(1);
    expect(result.files).toEqual({});
  });

  it('defaults to the mobile app ids', () => {
    const app = JSON.parse(readFileSync(resolve(mobileDir, 'app.json'), 'utf8')) as {
      expo: { android: { package: string }; ios: { bundleIdentifier: string } };
    };
    expect(dockerfile).toContain(`ARG PARKIO_ANDROID_PACKAGE=${app.expo.android.package}\n`);
    expect(dockerfile).toContain(`ARG PARKIO_IOS_BUNDLE_ID=${app.expo.ios.bundleIdentifier}\n`);
  });

  const mobilePlugin = resolve(mobileDir, 'plugins/withVerifiedAppLinks.js');
  it.skipIf(!existsSync(mobilePlugin))('claims the same paths as the mobile app', () => {
    const { APP_LINK_PATHS } = createRequire(import.meta.url)(mobilePlugin) as {
      APP_LINK_PATHS: Array<{ path?: string; pathPrefix?: string }>;
    };
    const mobilePaths = APP_LINK_PATHS.map((entry) => entry.path ?? `${entry.pathPrefix}*`);
    const result = render({ PARKIO_APPLE_TEAM_ID: FAKE_TEAM_ID });
    const components = (JSON.parse(result.files['apple-app-site-association']) as {
      applinks: { details: Array<{ components: Array<Record<string, string>> }> };
    }).applinks.details[0].components.map((component) => component['/']);
    expect(components).toEqual(mobilePaths);
  });

  it('gets the identity values in release builds from repository variables (empty when unset)', () => {
    const release = readFileSync(resolve(appDir, '../../../.github/workflows/release.yml'), 'utf8');
    expect(release).toContain(
      "${{ matrix.service == 'web' && format('PARKIO_ANDROID_CERT_SHA256={0}', vars.WEB_ANDROID_CERT_SHA256) || '' }}",
    );
    expect(release).toContain(
      "${{ matrix.service == 'web' && format('PARKIO_APPLE_TEAM_ID={0}', vars.WEB_APPLE_TEAM_ID) || '' }}",
    );
    expect(release).not.toMatch(/secrets\.WEB_(ANDROID_CERT_SHA256|APPLE_TEAM_ID)/);
  });

  it('runs the generator after the bundle is built and verified, with empty identity defaults', () => {
    const build = dockerfile.indexOf('--filter @parkio/web build');
    const verify = dockerfile.indexOf('node apps/web/scripts/verify-bundle-env.mjs');
    const generate = dockerfile.indexOf('RUN node apps/web/scripts/render-app-links.mjs --out apps/web/dist/.well-known');
    expect(build).toBeGreaterThan(0);
    expect(verify).toBeGreaterThan(build);
    expect(generate).toBeGreaterThan(verify);
    expect(dockerfile.indexOf('FROM nginx')).toBeGreaterThan(generate);
    expect(dockerfile).toContain('ARG PARKIO_ANDROID_CERT_SHA256=\n');
    expect(dockerfile).toContain('ARG PARKIO_APPLE_TEAM_ID=\n');
  });

  it.each(['= /.well-known/assetlinks.json', '= /.well-known/apple-app-site-association'])(
    'location %s serves JSON with a short lifetime and a 404 without the file, never the SPA shell',
    (selector) => {
      const body = locationBody(selector);
      expect(body, `nginx.conf has no "location ${selector}"`).toBeDefined();
      expect(body).toContain('default_type application/json;');
      expect(body).toContain('try_files $uri =404;');
      expect(body).not.toContain('/index.html');
      const maxAge = /add_header Cache-Control "public, max-age=(\d+)";/.exec(body ?? '')?.[1];
      expect(Number(maxAge)).toBeGreaterThan(0);
      expect(Number(maxAge)).toBeLessThanOrEqual(86_400);
    },
  );

  // scripts/smoke-image.mjs asks the running image for the same addresses.
  it('answers 404 under /.well-known/ for what the image does not have, never the SPA shell', () => {
    // ^~: no regular expression of the config takes one of these addresses away from this location.
    const body = locationBody('^~ /.well-known/');
    expect(body, 'nginx.conf has no "location ^~ /.well-known/"').toContain('try_files $uri =404;');
    expect(body).not.toContain('/index.html');
  });

  it('leads a password manager to the page where the password is changed', () => {
    const body = locationBody('= /.well-known/change-password');
    expect(body).toContain(`return 302 ${getRoutePath(ROUTE_IDS.PROFILE)};`);
    // nginx does not see the visitor's https: an address it completes itself would start with http.
    expect(body).toContain('absolute_redirect off;');
  });
});
