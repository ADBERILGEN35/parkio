import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync } from 'node:zlib';

const smokeScript = fileURLToPath(new URL('./smoke-image.mjs', import.meta.url));
const placeholder = 'fixture-map-key-not-a-real-provider-key';
const docker = process.env.PARKIO_DOCKER_COMMAND ?? 'docker';
const runId = `${process.pid}-${Date.now()}`;
const builtImages = [];

function command(file, args, options = {}) {
  return spawnSync(file, args, { encoding: 'utf8', ...options });
}

function fixtureSource(scenario) {
  const form = `document.getElementById("root").innerHTML="<main>Login<label>Email<input></label></main>"`;
  const loading = `document.getElementById("root").innerHTML="<main>Loading</main>"`;
  // Like the real page: a loading state first, and the form a moment later.
  const bootstrap = {
    'white-screen': `throw new Error("fixture module-evaluation failure ${placeholder}")`,
    'login-form-late': `${loading};setTimeout(() => { ${form} }, 1000)`,
    'login-form-never': loading,
  }[scenario] ?? form;
  // Like the real page in an `on` build: the worker is registered once the app has started. The
  // page of an `off` or `unregister` build registers nothing.
  const registers = !['service-worker-not-registered', 'mode-unset', 'unregister-build'].includes(scenario);
  const registration = registers ? 'navigator.serviceWorker.register("/sw.js");' : '';
  return `import { injected } from "./env.js";globalThis.__fixture=injected;${bootstrap};${registration}`;
}

/** The Explore page's app: it starts, never starts, or replaces the page with an error screen. */
function fixtureExploreSource(scenario) {
  if (scenario === 'explore-not-started') return '';
  const page = scenario === 'explore-error-screen'
    ? '<main role="alert"><h1>Something went wrong</h1></main>'
    : '<div data-testid="public-explore-product"><main><h1>Explore</h1></main></div>';
  return `document.getElementById("root").innerHTML=${JSON.stringify(page)};`;
}

function fixtureEnvSource(scenario) {
  const appEnv = scenario === 'wrong-app-env' ? 'development' : 'hosted-beta';
  const env = {
    VITE_APP_ENV: appEnv,
    VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1',
    VITE_SERVICE_WORKER_MODE:
      { 'service-worker-off': 'off', 'mode-unset': '', 'unregister-build': 'unregister' }[scenario] ?? 'on',
  };
  if (scenario !== 'missing-key') {
    env.VITE_MAPTILER_KEY = scenario === 'empty-key' ? '' : placeholder;
  }
  return `export const injected=${JSON.stringify(env)};`;
}

function buildFixtureImage(scenario) {
  const context = mkdtempSync(join(tmpdir(), `parkio-smoke-${scenario}-`));
  const image = `parkio/web-smoke-fixture:${runId}-${scenario}`;
  // The fixture runs on an nginx without add_header_inherit, where a location's own add_header
  // drops the server-level ones, so every location that sets a cache policy repeats the CSP.
  const csp = "add_header Content-Security-Policy \"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'\" always;";
  const noCache = 'add_header Cache-Control "no-cache";';
  const mapLocation = scenario === 'unmounted-route'
    ? `  location = /map { ${csp} ${noCache} try_files /map-unmounted.html =404; }`
    : '';
  const exploreCache = scenario === 'explore-without-cache-policy' ? '' : noCache;
  // The stock nginx log line records the query string and the referrer; the image must not.
  const quietLog = scenario === 'query-in-access-log'
    ? []
    : [
        'map $request_uri $smoke_request_path { ~^(?<path>[^?]*) $path; default "-"; }',
        `log_format no_query '$remote_addr "$request_method $smoke_request_path" $status';`,
      ];
  const accessLog = {
    'query-in-access-log': '',
    'access-log-off': '  access_log off;',
  }[scenario] ?? '  access_log /var/log/nginx/access.log no_query;';
  // "$uri/" sends a directory without an index to nginx's 403 and an error log line.
  const spaFallback = scenario === 'request-in-error-log'
    ? 'try_files $uri $uri/ /index.html;'
    : 'try_files $uri /index.html;';
  const manifestLocation = scenario === 'untyped-manifest'
    ? ''
    : '  location = /manifest.webmanifest { types { } default_type application/manifest+json; }';
  // Without these locations the app link paths fall to the SPA shell (200 text/html).
  const appLinkLocations = scenario === 'app-links-spa-fallback'
    ? []
    : ['/.well-known/assetlinks.json', '/.well-known/apple-app-site-association'].map(
      (path) => `  location = ${path} { types { } default_type application/json; try_files $uri =404; }`,
    );
  const wellKnownLocations = ['app-links-spa-fallback', 'well-known-spa-fallback'].includes(scenario)
    ? []
    : ['  location ^~ /.well-known/ { try_files $uri =404; }'];
  // Without "absolute_redirect off" nginx completes the address with http and its own host.
  const relativeRedirect = scenario === 'change-password-full-address' ? '' : 'absolute_redirect off; ';
  wellKnownLocations.push(`  location = /.well-known/change-password { ${relativeRedirect}return 302 /profile; }`);
  // As the image does: the copy beside a script for a browser that accepts Brotli.
  const brotliMaps = [
    `map $http_accept_encoding $smoke_suffix { ~*\\bbr\\b .br; default "${scenario === 'brotli-for-every-browser' ? '.br' : ''}"; }`,
    'map $uri $smoke_encoding { ~\\.br$ br; default ""; }',
  ];
  const scriptType = scenario === 'brotli-without-type' ? '' : 'types { application/javascript js br; } ';
  const vary = scenario === 'brotli-without-vary' ? '' : 'add_header Vary "Accept-Encoding"; ';
  const scriptLocation =
    `  location ~ ^/assets/.+\\.js$ { ${csp} ${scriptType}${vary}add_header Content-Encoding $smoke_encoding; ` +
    'try_files $uri$smoke_suffix $uri =404; }';
  writeFileSync(
    join(context, 'Dockerfile'),
    'FROM nginx:1.27-alpine\nCOPY default.conf /etc/nginx/conf.d/default.conf\nCOPY public/ /usr/share/nginx/html/\n',
  );
  writeFileSync(
    join(context, 'default.conf'),
    [
      ...quietLog,
      ...brotliMaps,
      'server {',
      '  listen 80;',
      '  root /usr/share/nginx/html;',
      accessLog,
      '  log_not_found off;',
      `  ${csp}`,
      '  location = /privacy { return 302 https://parkio.dev/privacy/; }',
      '  location = /terms { return 302 https://parkio.dev/terms/; }',
      `  location = /explore { ${csp} ${exploreCache} try_files /explore/index.html =404; }`,
      `  location = /explore/ { ${csp} ${noCache} try_files /explore/index.html =404; }`,
      mapLocation,
      scriptLocation,
      `  location / { ${spaFallback} }`,
      `  location = /index.html { ${csp} ${noCache} }`,
      manifestLocation,
      ...appLinkLocations,
      ...wellKnownLocations,
      '}',
      '',
    ].filter((line) => line !== '').join('\n'),
  );
  const publicDir = join(context, 'public');
  mkdirSync(join(publicDir, 'assets'), { recursive: true });
  mkdirSync(join(publicDir, 'icons'), { recursive: true });
  mkdirSync(join(publicDir, 'explore'), { recursive: true });
  writeFileSync(
    join(publicDir, 'index.html'),
    '<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>',
  );
  writeFileSync(join(publicDir, 'assets', 'app.js'), fixtureSource(scenario));
  if (scenario !== 'scripts-without-brotli') {
    const compressed = scenario === 'brotli-of-another-build' ? '/* another build */' : fixtureSource(scenario);
    writeFileSync(join(publicDir, 'assets', 'app.js.br'), brotliCompressSync(compressed));
  }
  writeFileSync(join(publicDir, 'assets', 'env.js'), fixtureEnvSource(scenario));
  // Like the real page: start-up markup in #root, replaced by the app's own page when it starts.
  writeFileSync(
    join(publicDir, 'explore', 'index.html'),
    '<!doctype html><html><body><div id="root"><section><h1>Public parking explore</h1><p>Loading</p></section></div>' +
      '<script type="module" src="/assets/explore.js"></script></body></html>',
  );
  writeFileSync(join(publicDir, 'assets', 'explore.js'), fixtureExploreSource(scenario));
  if (scenario === 'unmounted-route') {
    writeFileSync(
      join(publicDir, 'map-unmounted.html'),
      '<!doctype html><html><body><div id="root"></div><p>Static map chrome outside the SPA root</p></body></html>',
    );
  }
  for (const path of [
    'robots.txt', 'sitemap.xml', 'og-parkio.png', 'social-preview.png',
    'manifest.webmanifest', 'sw.js', 'icons/favicon-32.png',
    'icons/parkio-icon-192.png', 'icons/parkio-icon-512.png',
  ]) {
    writeFileSync(join(publicDir, path), 'fixture');
  }
  // A stamped worker, one whose install fails, or the one an unregister build ships in its place (D-F2).
  const workers = {
    'self-removing-worker': "self.addEventListener('activate', (event) => event.waitUntil(self.registration.unregister()));\n",
    'unregister-build': "self.addEventListener('activate', (event) => event.waitUntil(self.registration.unregister()));\n",
    'worker-install-fails':
      "const CACHE_VERSION = '0123456789abcdef';\n" +
      "self.addEventListener('install', (event) => event.waitUntil(Promise.reject(new Error('install failed'))));\n",
  };
  writeFileSync(
    join(publicDir, 'sw.js'),
    workers[scenario] ?? "const CACHE_VERSION = '0123456789abcdef';\nself.addEventListener('fetch', () => undefined);\n",
  );
  const result = command(docker, ['build', '--quiet', '--tag', image, context]);
  rmSync(context, { recursive: true, force: true });
  assert.equal(result.status, 0, `fixture build failed: ${result.stderr}`);
  builtImages.push(image);
  return image;
}

function runSmoke(image, port, { mockExternal = false, serviceWorkerMode } = {}) {
  const env = { ...process.env, SMOKE_ROOT_MOUNT_TIMEOUT_MS: '3000', SMOKE_SERVICE_WORKER_TIMEOUT_MS: '5000' };
  if (mockExternal) env.SMOKE_MOCK_EXTERNAL = '1';
  else delete env.SMOKE_MOCK_EXTERNAL;
  return command(process.execPath, [
    smokeScript,
    '--image',
    image,
    '--app-env',
    'hosted-beta',
    '--port',
    String(port),
    '--docker',
    docker,
    ...(serviceWorkerMode ? ['--service-worker-mode', serviceWorkerMode] : []),
  ], { env });
}

test('production-shaped image smoke detects rc5 failure modes and accepts a mounted SPA', async (t) => {
  const scenarios = [
    ['valid', true, /smoke-image: OK/],
    ['missing-key', false, /VITE_MAPTILER_KEY is MISSING/],
    ['empty-key', false, /VITE_MAPTILER_KEY is EMPTY/],
    ['wrong-app-env', false, /build-arg wiring is wrong/],
    ['white-screen', false, /SPA white-screen|uncaught page error/],
    ['login-form-late', true, /inputs=1 .*\n(?:.*\n)*smoke-image: OK/],
    ['login-form-never', false, /login page rendered no input fields/],
    ['explore-without-cache-policy', false, /\/explore must be served with Cache-Control: no-cache/],
    ['untyped-manifest', false, /\/manifest\.webmanifest must be application\/manifest\+json/],
    ['query-in-access-log', false, /access log must not record the query string or the referrer/],
    ['request-in-error-log', false, /must not end in an nginx error log line/],
    ['access-log-off', false, /access log did not record the probe requests/],
    ['app-links-spa-fallback', false, /\/\.well-known\/assetlinks\.json must be 404 \(no identity values\) or 200 application\/json/],
    ['well-known-spa-fallback', false, /\/\.well-known\/resource-that-should-not-exist\S+ must be 404, got HTTP 200/],
    ['change-password-full-address', false, /change-password must be a 302 to \/profile, got HTTP 302 http:\/\//],
    ['service-worker-off', false, /VITE_SERVICE_WORKER_MODE is "off" but "on" was expected/],
    ['service-worker-not-registered', false, /the page registered no service worker at \/sw\.js after it loaded \(mode on\)/],
    ['self-removing-worker', false, /\/sw\.js is the self-removing worker, but the service worker mode should be on/],
    ['worker-install-fails', false, /the service worker at \/sw\.js was registered but never became active/],
    ['scripts-without-brotli', false, /\/assets\/app\.js must be sent as Brotli to a browser that accepts it, got HTTP 200 none/],
    ['brotli-for-every-browser', false, /\/assets\/app\.js must be sent as it is to a browser without Brotli, got HTTP 200 br/],
    ['brotli-without-type', false, /\/assets\/app\.js has another content-type as Brotli: application\/octet-stream/],
    ['brotli-without-vary', false, /\/assets\/app\.js must say "Vary: Accept-Encoding"/],
    ['brotli-of-another-build', false, /\/assets\/app\.js as Brotli is not the same file/],
  ];

  try {
    let port = 18180;
    for (const [scenario, succeeds, expected] of scenarios) {
      await t.test(scenario, () => {
        const image = buildFixtureImage(scenario);
        const result = runSmoke(image, port++);
        const output = `${result.stdout}${result.stderr}`;
        assert.equal(result.status === 0, succeeds, output);
        assert.match(output, expected);
        if (scenario === 'valid') {
          assert.match(output, /csp=enforced/);
          assert.match(output, /VITE_SERVICE_WORKER_MODE=on/);
          assert.match(output, /service workers=\/sw\.js/);
          assert.match(output, /brotli \/assets\/app\.js = br \d+ of \d+ bytes, without br none/);
        }
        assert.doesNotMatch(output, new RegExp(placeholder));
      });
    }

    // The kill switch and a build without a mode pass when the release expects them (D-F2): an
    // empty VITE_SERVICE_WORKER_MODE is off, as in the build.
    for (const [scenario, mode, served] of [
      ['unregister-build', 'unregister', 'unregister'],
      ['mode-unset', 'off', '\\(unset, off\\)'],
    ]) {
      await t.test(`${scenario} with --service-worker-mode ${mode}`, () => {
        const image = buildFixtureImage(scenario);
        const result = runSmoke(image, port++, { serviceWorkerMode: mode });
        const output = `${result.stdout}${result.stderr}`;
        assert.equal(result.status, 0, output);
        assert.match(output, /smoke-image: OK/);
        assert.match(output, new RegExp(`VITE_SERVICE_WORKER_MODE=${served}`));
        assert.match(output, /service workers=\(none\)/);
      });
    }

    // The routes after sign-in run only with the external calls mocked. Explore must show its own
    // page: its start-up markup alone, or an error screen in its place, is not the page (WEBX-02).
    for (const [scenario, failure] of [
      ['valid', null],
      ['explore-not-started', /\/explore did not show its page \(\[data-testid="public-explore-product"\]\)/],
      ['explore-error-screen', /\/explore did not show its page \(\[data-testid="public-explore-product"\]\)/],
    ]) {
      await t.test(`mocked routes: ${scenario}`, () => {
        const image = buildFixtureImage(scenario);
        const result = runSmoke(image, port++, { mockExternal: true });
        const output = `${result.stdout}${result.stderr}`;
        if (failure) {
          assert.notEqual(result.status, 0, output);
          assert.match(output, failure);
          assert.doesNotMatch(output, /smoke-image: OK/);
        } else {
          assert.equal(result.status, 0, output);
          assert.match(output, /smoke-image: OK/);
          assert.match(output, /\/explore/);
        }
        assert.doesNotMatch(output, new RegExp(placeholder));
      });
    }

    await t.test('unmounted-route', () => {
      const image = buildFixtureImage('unmounted-route');
      const result = runSmoke(image, port++, { mockExternal: true });
      const output = `${result.stdout}${result.stderr}`;
      assert.notEqual(result.status, 0, output);
      assert.match(output, /csp=enforced/);
      assert.match(output, /#root children=[1-9]/);
      assert.match(output, /\/map did not mount the SPA in #root/);
      assert.match(output, /nonempty body text outside #root is not a mount/);
      assert.doesNotMatch(output, /smoke-image: OK/);
      assert.doesNotMatch(output, new RegExp(placeholder));
    });
  } finally {
    if (builtImages.length > 0) {
      command(docker, ['image', 'rm', '--force', ...builtImages]);
    }
  }
});
