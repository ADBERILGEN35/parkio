#!/usr/bin/env node
/**
 * Production-shaped image smoke test for the Parkio web SPA.
 *
 * Runs the built container and asserts the application actually *mounts* - not merely that
 * nginx answers. Defect I11 (v1.0.0-rc5) passed every HTTP-level check: index.html and all
 * assets returned 200 while `config/env.ts` threw during module evaluation, so React never
 * mounted and every route rendered a blank page.
 *
 * Detects:
 *   1. missing VITE_MAPTILER_KEY in the served bundle
 *   2. empty VITE_MAPTILER_KEY in the served bundle
 *   3. wrong build-arg wiring (VITE_APP_ENV not the expected environment)
 *   4. SPA white-screen: #root never receives children, or a module-evaluation pageerror
 *   5. the service worker in another mode than expected (D-F2; `on` unless --service-worker-mode
 *      says otherwise): the served VITE_SERVICE_WORKER_MODE, which /sw.js the image serves, and
 *      whether the page registers a worker
 *   6. a script or stylesheet that a browser with Brotli does not get as Brotli, gets with another
 *      type or content, or that a browser without Brotli cannot read
 *
 * Browser mount checks use locators (not page.evaluate / waitForFunction) so nginx
 * `script-src 'self'` stays enforced. bypassCSP is not used for acceptance.
 * Extra mocked-API routes must mount into `#root`; nonempty body text outside
 * `#root` is not a successful mount.
 *
 * No configuration value is ever printed - only names and PRESENT/EMPTY/MISSING statuses.
 *
 * Usage:
 *   node scripts/smoke-image.mjs --image <ref> [--app-env hosted-beta] [--port 18080]
 *                               [--docker docker] [--csp-web-domain app.parkio.dev]
 *                               [--csp-api-domain api.parkio.dev]
 *                               [--csp-media-domain media.parkio.dev]
 *                               [--csp-map-connect-src https://api.maptiler.com]
 *                               [--service-worker-mode on|off|unregister]
 *
 * Exit code 0 = smoke passed.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import http from 'node:http';
import { createRequire } from 'node:module';
import { brotliDecompressSync } from 'node:zlib';

const require = createRequire(import.meta.url);

function parseArgs(argv) {
  const out = {
    image: undefined,
    appEnv: 'hosted-beta',
    port: '18080',
    docker: 'docker',
    // The image takes its CSP connect-src from the container's environment at start (B9) and refuses
    // to start without it. Defaults are the production origins the bundle and the mocks below use.
    // In production the bundle's API is on the page's own origin ('self'); the page is on 127.0.0.1
    // here, so the web host is named as well (D-F4).
    cspWebDomain: 'app.parkio.dev',
    cspApiDomain: 'api.parkio.dev',
    cspMediaDomain: 'media.parkio.dev',
    cspMapConnectSrc: 'https://api.maptiler.com',
    // D-F2: the release image registers the service worker (frontend/apps/web/Dockerfile).
    serviceWorkerMode: 'on',
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--image') out.image = argv[++i];
    else if (argv[i] === '--app-env') out.appEnv = argv[++i];
    else if (argv[i] === '--port') out.port = argv[++i];
    else if (argv[i] === '--docker') out.docker = argv[++i];
    else if (argv[i] === '--csp-web-domain') out.cspWebDomain = argv[++i];
    else if (argv[i] === '--csp-api-domain') out.cspApiDomain = argv[++i];
    else if (argv[i] === '--csp-media-domain') out.cspMediaDomain = argv[++i];
    else if (argv[i] === '--csp-map-connect-src') out.cspMapConnectSrc = argv[++i];
    else if (argv[i] === '--service-worker-mode') out.serviceWorkerMode = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!out.image) throw new Error('--image is required');
  if (!['on', 'off', 'unregister'].includes(out.serviceWorkerMode)) {
    throw new Error('--service-worker-mode must be on, off or unregister');
  }
  return out;
}

const {
  image, appEnv, port, docker, cspWebDomain, cspApiDomain, cspMediaDomain, cspMapConnectSrc, serviceWorkerMode,
} = parseArgs(process.argv.slice(2));
/** The production connect-src (docker/docker-compose.hosted-beta.yml) plus the web host by name. */
const cspConnectSrc =
  `'self' https://${cspWebDomain} https://${cspApiDomain} https://${cspMediaDomain} ${cspMapConnectSrc}`;
const containerName = `parkio-web-smoke-${process.pid}`;
const baseUrl = `http://127.0.0.1:${port}`;
const failures = [];
const rootMountTimeoutMs = Number.parseInt(process.env.SMOKE_ROOT_MOUNT_TIMEOUT_MS ?? '20000', 10);
// How long a mounted page has to start its worker (`on`), or to show that it starts none.
const serviceWorkerTimeoutMs = Number.parseInt(process.env.SMOKE_SERVICE_WORKER_TIMEOUT_MS ?? '15000', 10);
const serviceWorkerQuietMs = 2000;

/**
 * A page's own element, which only the app renders. Explore ships its heading and loading state in
 * #root of its HTML, so "#root has children and the body has text" holds before any script runs and
 * after the app fails to start: that check alone proves nothing on this page.
 */
const PAGE_MARKERS = new Map([['/explore', '[data-testid="public-explore-product"]']]);

/**
 * The page's own element shows, and still shows once the page's requests have settled: an error
 * screen that replaces the page after its data arrives fails too.
 */
async function showsPage(page, marker) {
  const element = page.locator(marker).first();
  try {
    await element.waitFor({ state: 'visible', timeout: rootMountTimeoutMs });
  } catch {
    return false;
  }
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  return element.isVisible();
}

async function waitForRootMount(page) {
  const rootChild = page.locator('#root > *');
  try {
    await rootChild.first().waitFor({ state: 'attached', timeout: rootMountTimeoutMs });
  } catch {
    return { mounted: false, rootChildren: await rootChild.count() };
  }
  return { mounted: true, rootChildren: await rootChild.count() };
}

function sh(file, args, opts = {}) {
  return execFileSync(file, args, { encoding: 'utf8', ...opts });
}

function stopContainer() {
  spawnSync(docker, ['rm', '-f', containerName], { stdio: 'ignore' });
}

async function waitForHttp(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no attempt made';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = String(error);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`timed out waiting for ${url}: ${lastError}`);
}

/** Reads the injected import.meta.env object out of the *served* JS assets. */
async function readServedEnv() {
  const indexHtml = await (await waitForHttp(`${baseUrl}/`)).text();
  const scriptPaths = [...indexHtml.matchAll(/src="([^"]+\.js)"/g)].map((m) => m[1]);
  if (scriptPaths.length === 0) throw new Error('index.html referenced no JS entry point');

  const seen = new Set();
  const queue = [...scriptPaths];
  while (queue.length > 0) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    const url = path.startsWith('http') ? path : `${baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
    const response = await fetch(url);
    if (!response.ok) continue;
    const source = await response.text();
    const appEnvMember = /["']?\bVITE_APP_ENV["']?\s*:/.exec(source);
    if (appEnvMember) {
      const anchor = appEnvMember.index;
      const window = source.slice(Math.max(0, anchor - 4000), anchor + 4000);
      const env = {};
      const pair = /["']?(VITE_[A-Z0-9_]+)["']?\s*:\s*"((?:[^"\\]|\\.)*)"/g;
      let match;
      while ((match = pair.exec(window)) !== null) env[match[1]] = match[2];
      if (Object.keys(env).length > 0) return env;
    }
    // Follow same-origin static asset references so Vite's relative imports (for example
    // `./env-ABC.js`) and lazy chunks are reachable from the entry module.
    for (const ref of source.matchAll(/["'`]([^"'`]+\.js)["'`]/g)) {
      const resolved = new URL(ref[1], url);
      if (resolved.origin === baseUrl && resolved.pathname.startsWith('/assets/')) {
        queue.push(resolved.href);
      }
    }
  }
  throw new Error('could not find the injected import.meta.env object in any served asset');
}

async function checkPublicStaticSurface() {
  const required = [
    '/robots.txt',
    '/sitemap.xml',
    '/icons/favicon-32.png',
    '/icons/parkio-icon-192.png',
    '/icons/parkio-icon-512.png',
    '/og-parkio.png',
    '/social-preview.png',
    '/manifest.webmanifest',
    '/sw.js',
  ];
  for (const path of required) {
    const response = await fetch(`${baseUrl}${path}`);
    console.log(`smoke-image: static ${path} = HTTP ${response.status}`);
    if (!response.ok) failures.push(`required static resource ${path} returned HTTP ${response.status}`);
  }

  const explore = await fetch(`${baseUrl}/explore`);
  const exploreHtml = await explore.text();
  if (!explore.ok || !exploreHtml.includes('Public parking explore')) {
    failures.push('/explore did not return the crawler-readable public entry');
  }

  // Each HTML entry names the hashed bundles of this release. An entry the browser may reuse
  // without asking keeps loading the previous release after a deploy, when its chunks are gone.
  for (const path of ['/', '/explore', '/explore/', '/map']) {
    const response = path === '/explore' ? explore : await fetch(`${baseUrl}${path}`);
    const cacheControl = response.headers.get('cache-control') ?? '(none)';
    console.log(`smoke-image: cache ${path} = ${cacheControl}`);
    if (cacheControl !== 'no-cache') {
      failures.push(`${path} must be served with Cache-Control: no-cache, got ${cacheControl}`);
    }
  }

  const manifest = await fetch(`${baseUrl}/manifest.webmanifest`);
  const manifestType = manifest.headers.get('content-type') ?? '(none)';
  if (!manifestType.startsWith('application/manifest+json')) {
    failures.push(`/manifest.webmanifest must be application/manifest+json, got ${manifestType}`);
  }

  // Verified app links exist only when the image was built with the identity values: then 200 JSON,
  // otherwise 404. Never the SPA shell, which a verifier would read as a broken claim.
  for (const path of ['/.well-known/assetlinks.json', '/.well-known/apple-app-site-association']) {
    const response = await fetch(`${baseUrl}${path}`);
    const type = response.headers.get('content-type') ?? '(none)';
    const body = await response.text();
    console.log(`smoke-image: app link ${path} = HTTP ${response.status} ${type}`);
    if (response.status === 404) continue;
    if (response.status !== 200 || !type.startsWith('application/json')) {
      failures.push(`${path} must be 404 (no identity values) or 200 application/json, got HTTP ${response.status} ${type}`);
      continue;
    }
    try {
      JSON.parse(body);
    } catch {
      failures.push(`${path} is not valid JSON`);
    }
  }

  // An address there without a file is a 404. A password manager asks for this one, which no site has, to
  // learn whether this server's status codes can be trusted (W3C, "Detecting the reliability of HTTP
  // status codes").
  const unknownPath = '/.well-known/resource-that-should-not-exist-whose-status-code-should-not-be-200';
  const unknown = await fetch(`${baseUrl}${unknownPath}`);
  console.log(`smoke-image: well-known ${unknownPath} = HTTP ${unknown.status}`);
  if (unknown.status !== 404) failures.push(`${unknownPath} must be 404, got HTTP ${unknown.status}`);

  // The path alone: the container does not see the visitor's https, so a full address would be wrong.
  const profileRedirect = await fetch(`${baseUrl}/.well-known/change-password`, { redirect: 'manual' });
  const profileRedirectTarget = profileRedirect.headers.get('location') ?? '(none)';
  if (profileRedirect.status !== 302 || profileRedirectTarget !== '/profile') {
    failures.push(
      `/.well-known/change-password must be a 302 to /profile, got HTTP ${profileRedirect.status} ${profileRedirectTarget}`,
    );
  }

  for (const [path, location] of [
    ['/privacy', 'https://parkio.dev/privacy/'],
    ['/terms', 'https://parkio.dev/terms/'],
  ]) {
    const response = await fetch(`${baseUrl}${path}`, { redirect: 'manual' });
    if (response.status !== 302 || response.headers.get('location') !== location) {
      failures.push(`${path} did not return the authoritative 302 redirect`);
    }
  }
}

/** An asset as the server sends it to a browser that accepts `encodings`. fetch would decode it. */
function sentAsset(path, encodings) {
  return new Promise((resolve, reject) => {
    http
      .get(`${baseUrl}${path}`, { headers: { 'accept-encoding': encodings } }, (response) => {
        const parts = [];
        response.on('data', (part) => parts.push(part));
        response.on('error', reject);
        response.on('end', () => {
          const { headers, statusCode: status } = response;
          resolve({ status, headers, encoding: headers['content-encoding'] ?? 'none', body: Buffer.concat(parts) });
        });
      })
      .on('error', reject);
  });
}

/**
 * The first script and the first stylesheet that the page names. nginx has no Brotli module: it sends
 * the copy that the build wrote beside the file, and a wrong rule there sends a browser bytes that it
 * cannot read. Nothing else notices a copy that is missing: the page works, only slower.
 */
async function checkBrotliAssets() {
  const page = await (await fetch(`${baseUrl}/`)).text();
  const named = [/src="(\/assets\/[^"]+\.js)"/, /href="(\/assets\/[^"]+\.css)"/].map((link) => link.exec(page)?.[1]);
  for (const path of named.filter(Boolean)) {
    const plain = await sentAsset(path, 'gzip');
    const brotli = await sentAsset(path, 'gzip, deflate, br, zstd');
    console.log(
      `smoke-image: brotli ${path} = ${brotli.encoding} ${brotli.body.length} of ${plain.body.length} bytes, without br ${plain.encoding}`,
    );
    if (plain.status !== 200 || plain.encoding !== 'none') {
      failures.push(`${path} must be sent as it is to a browser without Brotli, got HTTP ${plain.status} ${plain.encoding}`);
      continue;
    }
    if (brotli.status !== 200 || brotli.encoding !== 'br') {
      failures.push(`${path} must be sent as Brotli to a browser that accepts it, got HTTP ${brotli.status} ${brotli.encoding}`);
      continue;
    }
    for (const header of ['content-type', 'cache-control', 'vary']) {
      if (brotli.headers[header] !== plain.headers[header]) {
        failures.push(`${path} has another ${header} as Brotli: ${brotli.headers[header]} instead of ${plain.headers[header]}`);
      }
    }
    if (!/\baccept-encoding\b/i.test(plain.headers.vary ?? '')) {
      failures.push(`${path} must say "Vary: Accept-Encoding", or a shared cache hands Brotli to everyone`);
    }
    let decoded;
    try {
      decoded = brotliDecompressSync(brotli.body);
    } catch {
      /* not Brotli at all: reported below */
    }
    if (!decoded?.equals(plain.body)) failures.push(`${path} as Brotli is not the same file`);
  }
}

// Reset, verification and invite links carry a one-time token in the query string, and the pages
// they open send it again as the referrer of their asset requests. The container log is collected
// and kept, so neither may be written to it: not by the access log, and not by an error log line,
// which prints the request line and the referrer of the request it is about.
/** D-F2: an `unregister` image serves the worker that removes itself; every other one the stamped worker. */
async function checkServiceWorkerScript() {
  const source = await (await fetch(`${baseUrl}/sw.js`)).text();
  const removesItself = source.includes('self.registration.unregister()');
  console.log(`smoke-image: /sw.js = ${removesItself ? 'the self-removing worker' : 'the worker'}`);
  if (serviceWorkerMode === 'unregister' && !removesItself) {
    failures.push('/sw.js is not the self-removing worker of an unregister build');
  }
  if (serviceWorkerMode !== 'unregister' && removesItself) {
    failures.push(`/sw.js is the self-removing worker, but the service worker mode should be ${serviceWorkerMode}`);
  }
  if (source.includes('__PARKIO_SW_VERSION__')) {
    failures.push('/sw.js still has its version placeholder: the build did not stamp it');
  }
}

async function checkLogPrivacy() {
  const canary = 'smoke-log-canary';
  const referer = `${baseUrl}/verify-email?token=${canary}`;
  // A page, a missing asset and a directory without an index: the request shapes that reach
  // the access log, the "not found" path and the "directory index" path of nginx.
  const probes = ['/reset-password', '/assets/smoke-log-probe.js', '/icons/'];
  for (const path of probes) {
    await fetch(`${baseUrl}${path}?token=${canary}`, { headers: { referer }, redirect: 'manual' });
  }
  // The request line of a probe as any access log format writes it: the path, then a space, the
  // closing quote or, in a format that keeps the query, the question mark.
  const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const recorded = (log, path) => new RegExp(`GET ${escapeRegExp(path)}[ "?]`).test(log);
  let accessLog = '';
  let errorLog = '';
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const result = spawnSync(docker, ['logs', containerName], { encoding: 'utf8' });
    if (result.status !== 0) {
      failures.push('could not read the container log to check that it records no query string');
      return;
    }
    accessLog = result.stdout;
    errorLog = result.stderr;
    if (probes.every((path) => recorded(accessLog, path))) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const inAccessLog = accessLog.includes(canary);
  const inErrorLog = errorLog.includes(canary);
  const unrecorded = probes.filter((path) => !recorded(accessLog, path));
  console.log(
    `smoke-image: log query/referrer: access=${inAccessLog ? 'RECORDED' : 'absent'} error=${inErrorLog ? 'RECORDED' : 'absent'} probes=${probes.length - unrecorded.length}/${probes.length}`,
  );
  if (inAccessLog) {
    failures.push('the access log must not record the query string or the referrer (one-time tokens travel there)');
  }
  if (inErrorLog) {
    failures.push('a request with a query string or a referrer must not end in an nginx error log line (it prints both)');
  }
  // Without this the check would pass on an image that logs nothing, or before the lines arrive.
  if (!inAccessLog && unrecorded.length > 0) {
    failures.push(`the access log did not record the probe requests (${unrecorded.join(', ')}), so the log check proved nothing`);
  }
}

async function checkMount() {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch {
    try {
      ({ chromium } = require('@playwright/test'));
    } catch {
      return { skipped: 'playwright is not installed' };
    }
  }

  const browser = await chromium.launch();
  try {
    // CSP is a product control. Do not bypass it for acceptance.
    const context = await browser.newContext({ bypassCSP: false });
    const page = await context.newPage();
    // CI image acceptance uses the production-shaped public API URL in the bundle,
    // but must never contact live APIs or map providers. Opt in only for that run.
    if (process.env.SMOKE_MOCK_EXTERNAL === '1') {
      await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.origin === baseUrl) return route.continue();
        if (url.hostname === cspWebDomain || url.hostname === cspApiDomain) {
          if (url.pathname.endsWith('/public/explore/facilities')) {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                facilities: [], municipalTotalInScope: 0, municipalHiddenCount: 0,
                communitySpotCountInScope: null,
              }),
            });
          }
          return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
        }
        return route.abort();
      });
    }
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    const loginResponse = await page.goto(`${baseUrl}/login`, { waitUntil: 'load', timeout: 45_000 });
    const csp = loginResponse?.headers()['content-security-policy'] ?? '';
    if (!csp.includes("script-src 'self'")) {
      failures.push("login response CSP missing script-src 'self'");
    }
    if (/\bunsafe-eval\b/.test(csp)) {
      failures.push('login response CSP contains unsafe-eval');
    }

    const loginMount = await waitForRootMount(page);
    // The page shows a loading state first and the form a moment later.
    if (loginMount.mounted) {
      await page.locator('input').first().waitFor({ state: 'visible', timeout: rootMountTimeoutMs }).catch(() => {});
    }
    const rootChildren = loginMount.rootChildren;
    const textLength = (await page.locator('body').innerText()).trim().length;
    const inputCount = await page.locator('input').count();
    // D-F2: an `on` page registers /sw.js once it has loaded; any other registers nothing. The
    // context lists the workers its pages started, without running script in the page.
    let serviceWorkerActive = false;
    if (serviceWorkerMode === 'on') {
      if (context.serviceWorkers().length === 0) {
        await context.waitForEvent('serviceworker', { timeout: serviceWorkerTimeoutMs }).catch(() => undefined);
      }
      // Registered is not enough: a worker whose install fails never becomes active. This runs in
      // the worker, not in the page, so the page's CSP stays as it is served. The outer timer ends
      // the wait for a worker whose thread is blocked, which never answers the evaluation.
      const [worker] = context.serviceWorkers();
      if (worker) {
        let timer;
        serviceWorkerActive = await Promise.race([
          worker
            .evaluate(async (timeout) => {
              const until = Date.now() + timeout;
              while (Date.now() < until) {
                if (self.registration.active?.state === 'activated') return true;
                await new Promise((done) => setTimeout(done, 100));
              }
              return false;
            }, serviceWorkerTimeoutMs)
            .catch(() => false),
          new Promise((done) => {
            timer = setTimeout(() => done(false), serviceWorkerTimeoutMs + 5_000);
          }),
        ]).finally(() => clearTimeout(timer));
      }
    } else {
      await page.waitForTimeout(serviceWorkerQuietMs);
    }
    const serviceWorkers = context.serviceWorkers().map((worker) => new URL(worker.url()).pathname);
    const routes = [];
    if (process.env.SMOKE_MOCK_EXTERNAL === '1') {
      for (const path of ['/explore', '/map', '/admin/waitlist', '/register?lang=tr', '/register?lang=en']) {
        await page.goto(`${baseUrl}${path}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
        const routeMount = await waitForRootMount(page);
        const visible = (await page.locator('body').innerText()).trim().length;
        if (!routeMount.mounted) {
          failures.push(
            `${path} did not mount the SPA in #root` +
              (visible > 0 ? ' (nonempty body text outside #root is not a mount)' : ''),
          );
          continue;
        }
        if (visible === 0) {
          failures.push(`${path} rendered no visible text`);
          continue;
        }
        const marker = PAGE_MARKERS.get(path);
        if (marker && !(await showsPage(page, marker))) {
          failures.push(`${path} did not show its page (${marker}); start-up markup in #root is not the page`);
          continue;
        }
        routes.push(path);
      }
    }
    await context.close();
    await browser.close();
    return {
      rootChildren, textLength, inputCount, pageErrors, routes, serviceWorkers, serviceWorkerActive,
      cspPresent: Boolean(csp),
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

async function main() {
  console.log(`smoke-image: image=${image} app_env=${appEnv} port=${port}`);
  stopContainer();
  sh(docker, [
    'run', '-d', '--name', containerName, '-p', `127.0.0.1:${port}:80`,
    '-e', `PARKIO_WEB_CSP_CONNECT_SRC=${cspConnectSrc}`,
    image,
  ]);

  try {
    // ---- 1-3: served bundle configuration ----
    const env = await readServedEnv();
    const publicConfigValues = Object.values(env).filter(
      (value) => typeof value === 'string' && value.length > 0,
    );
    const redact = (message) =>
      publicConfigValues.reduce(
        (safe, value) => safe.replaceAll(value, '[REDACTED_PUBLIC_CONFIG]'),
        String(message),
      );
    const servedAppEnv = env.VITE_APP_ENV ?? '';
    console.log(`smoke-image: VITE_APP_ENV=${servedAppEnv || '(unset)'}`);
    if (servedAppEnv !== appEnv) {
      failures.push(
        `VITE_APP_ENV is "${servedAppEnv}" but "${appEnv}" was expected (build-arg wiring is wrong)`,
      );
    }

    for (const key of ['VITE_API_BASE_URL', 'VITE_MAPTILER_KEY']) {
      const status = !(key in env) ? 'MISSING' : env[key].trim() === '' ? 'EMPTY' : 'PRESENT';
      console.log(`smoke-image:   ${key} = ${status}`);
      if (status !== 'PRESENT') failures.push(`${key} is ${status} in the served bundle`);
    }

    // ---- D-F2: the service worker mode the bundle was built with, and the worker it serves ----
    // An unset or empty value is `off`, as in the build (vite-plugins/serviceWorkerVersion.ts).
    const servedServiceWorkerMode = env.VITE_SERVICE_WORKER_MODE || 'off';
    const servedLabel = env.VITE_SERVICE_WORKER_MODE || '(unset, off)';
    console.log(`smoke-image: VITE_SERVICE_WORKER_MODE=${servedLabel}`);
    if (servedServiceWorkerMode !== serviceWorkerMode) {
      failures.push(
        `VITE_SERVICE_WORKER_MODE is "${servedLabel}" but "${serviceWorkerMode}" was expected (build-arg wiring is wrong)`,
      );
    }
    await checkServiceWorkerScript();

    // ---- 4: crawler/static files and legal redirects must be readable in the image ----
    await checkPublicStaticSurface();
    await checkBrotliAssets();

    await checkLogPrivacy();

    // ---- 5: the SPA must actually mount ----
    const mount = await checkMount();
    if (mount.skipped) {
      failures.push(
        `white-screen guard could not run (${mount.skipped}); install playwright so this gate is enforced`,
      );
    } else {
      console.log(
        `smoke-image: #root children=${mount.rootChildren} bodyText=${mount.textLength} inputs=${mount.inputCount} pageErrors=${mount.pageErrors.length} csp=${mount.cspPresent ? 'enforced' : 'missing'} routes=${mount.routes.join(',')}`,
      );
      if (mount.rootChildren === 0) {
        failures.push('SPA white-screen: #root received no children (React never mounted)');
      }
      if (mount.textLength === 0) failures.push('SPA rendered no visible text');
      if (mount.inputCount === 0) failures.push('login page rendered no input fields');
      console.log(`smoke-image: service workers=${mount.serviceWorkers.join(',') || '(none)'}`);
      if (serviceWorkerMode === 'on' && !mount.serviceWorkers.includes('/sw.js')) {
        failures.push('the page registered no service worker at /sw.js after it loaded (mode on)');
      } else if (serviceWorkerMode === 'on' && !mount.serviceWorkerActive) {
        failures.push(
          'the service worker at /sw.js was registered but never became active ' +
            `(its install failed, or it took longer than ${serviceWorkerTimeoutMs} ms)`,
        );
      }
      if (serviceWorkerMode !== 'on' && mount.serviceWorkers.length > 0) {
        failures.push(`the page registered a service worker although the mode is ${serviceWorkerMode}`);
      }
      for (const error of mount.pageErrors) {
        failures.push(`uncaught page error: ${redact(error).slice(0, 300)}`);
      }
    }
  } finally {
    try {
      const logs = sh(docker, ['logs', '--tail', '20', containerName], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (failures.length > 0 && logs.trim()) console.error(`\nsmoke-image: container logs:\n${logs}`);
    } catch {
      /* logs are best-effort diagnostics only */
    }
    stopContainer();
  }

  if (failures.length > 0) {
    console.error('\nsmoke-image: FAILED');
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log('smoke-image: OK');
}

main().catch((error) => {
  stopContainer();
  console.error(`smoke-image: FAILED\n  - ${error.message ?? error}`);
  process.exit(1);
});
