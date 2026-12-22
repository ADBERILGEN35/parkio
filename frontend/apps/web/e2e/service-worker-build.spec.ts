import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page, type Response } from '@playwright/test';

/**
 * D-F2 on the built app (E2E-WE-18): `vite build` with VITE_SERVICE_WORKER_MODE=on, served the way
 * the image serves it (a path without a file gets its page), in Chromium with real Cache Storage.
 * The build's API address is this server's /api/v1, so the app's own API calls come from the
 * worker's origin, the case the worker must leave alone; the server answers them with JSON that a
 * cache would be allowed to keep. Release B is the same build with another version stamped into
 * its worker, as the next release gets. Synthetic releases: service-worker-upgrade.spec.ts.
 */

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const viteBin = join(dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js');
const offlineTitle = /<title>([^<]+)<\/title>/.exec(readFileSync(join(appDir, 'public/offline.html'), 'utf8'))![1];

const contentTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

/** Serves one build at a time from a fixed origin; `down` drops every connection (offline). */
class BuildServer {
  root = '';
  down = false;
  private readonly server: Server = createServer((request, response) => {
    if (this.down) {
      request.socket.destroy();
      return;
    }
    const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (pathname.startsWith('/api/')) {
      const probe = pathname === '/api/v1/sw-probe';
      response.writeHead(probe ? 200 : 401, {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=3600',
      });
      response.end(probe ? '{"probe":true}' : '{"code":"UNAUTHENTICATED"}');
      return;
    }
    const page = join(this.root, pathname, 'index.html');
    const file =
      extname(pathname) !== '' ? join(this.root, pathname) : existsSync(page) ? page : join(this.root, 'index.html');
    let body: Buffer;
    try {
      body = readFileSync(file);
    } catch {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    response.end(body);
  });

  async start() {
    await new Promise<void>((done) => this.server.listen(0, '127.0.0.1', done));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop() {
    this.server.closeAllConnections();
    await new Promise<void>((done) => this.server.close(() => done()));
  }
}

let tmp: string;
let server: BuildServer;
let origin: string;
let buildA: string;
let buildB: string;
let entryScript: string;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  server = new BuildServer();
  origin = await server.start();
  tmp = mkdtempSync(join(tmpdir(), 'parkio-sw-build-'));
  buildA = join(tmp, 'A');
  execFileSync(process.execPath, [viteBin, 'build', '--outDir', buildA, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: appDir,
    stdio: 'inherit',
    // Only these build settings, whatever the shell has: no sign-in provider, map or reporting host.
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('VITE_'))),
      VITE_SERVICE_WORKER_MODE: 'on',
      VITE_APP_ENV: 'test',
      VITE_API_BASE_URL: `${origin}/api/v1`,
      VITE_FRONTEND_ERROR_REPORTING: 'disabled',
    },
  });
  entryScript = /<script type="module" crossorigin src="(\/assets\/main-[\w-]+\.js)"><\/script>/.exec(
    readFileSync(join(buildA, 'index.html'), 'utf8'),
  )?.[1] ?? '';

  buildB = join(tmp, 'B');
  cpSync(buildA, buildB, { recursive: true });
  const worker = readFileSync(join(buildA, 'sw.js'), 'utf8');
  const version = /const CACHE_VERSION = '([0-9a-f]{16})';/.exec(worker)![1];
  writeFileSync(join(buildB, 'sw.js'), worker.replaceAll(version, 'b2b2b2b2b2b2b2b2'));
});

test.afterAll(async () => {
  await server?.stop();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test.beforeEach(() => {
  server.root = buildA;
  server.down = false;
});

/** Requests the page sends to any other origin: none may leave the test's server. */
function watchOtherOrigins(page: Page) {
  const others: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== origin) others.push(request.url());
  });
  return others;
}

/** Opens the sign-in page of the build and waits until the worker controls it. */
async function visitControlled(page: Page) {
  await page.goto(`${origin}/login`);
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null), { timeout: 20_000 })
    .toBe(`${origin}/sw.js`);
}

async function cacheState(page: Page) {
  return page.evaluate(async () => {
    const names = await caches.keys();
    const paths: string[] = [];
    for (const name of names) {
      for (const request of await (await caches.open(name)).keys()) {
        paths.push(new URL(request.url).pathname);
      }
    }
    return { names, paths: paths.sort() };
  });
}

test('names the script of the page after main.tsx, with its stylesheet (WX-31)', () => {
  const html = readFileSync(join(buildA, 'index.html'), 'utf8');

  expect(entryScript).toMatch(/^\/assets\/main-/);
  expect(html).toMatch(/<link rel="stylesheet" crossorigin href="\/assets\/main-[\w-]+\.css">/);
  expect(html).not.toContain('registerServiceWorker');
  // As a file of its own the registration can go by the name of any helper merged into it.
  expect(readFileSync(join(buildA, entryScript), 'utf8')).toContain('/sw.js');
});

test('registers the worker from the built page, which then controls it (E2E-WE-18)', async ({ page }) => {
  const others = watchOtherOrigins(page);

  await visitControlled(page);

  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(1);
  expect(others).toEqual([]);
});

test('answers a page opened offline with the offline page, which offers a reload', async ({ page }) => {
  await visitControlled(page);

  server.down = true;
  await page.goto(`${origin}/map`);

  await expect(page).toHaveTitle(offlineTitle);
  await expect(page.getByRole('link', { name: 'Yenile' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Reload' })).toBeVisible();
});

test('leaves the API to the browser and keeps no API response, only versioned build files', async ({ page }) => {
  const others = watchOtherOrigins(page);
  await visitControlled(page);
  const apiResponses: Response[] = [];
  page.on('response', (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/')) apiResponses.push(response);
  });

  await page.reload(); // the app's start-up requests, now from a page the worker controls
  await expect(page.locator('#root')).not.toBeEmpty();
  const probe = await page.evaluate(async () => (await fetch('/api/v1/sw-probe')).json());

  expect(probe).toEqual({ probe: true });
  expect(apiResponses.length).toBeGreaterThan(0);
  expect(apiResponses.filter((response) => response.fromServiceWorker()).map((response) => response.url())).toEqual([]);
  const { paths } = await cacheState(page);
  expect(paths.filter((path) => !path.startsWith('/assets/'))).toEqual(['/offline.html']);
  expect(paths).toContain(entryScript);
  expect(others).toEqual([]);
});

test('keeps only the new release’s cache after an upgrade, and the page keeps working', async ({ page }) => {
  await visitControlled(page);
  await page.reload();
  await expect.poll(async () => (await cacheState(page)).paths).toContain(entryScript);
  const [cacheA] = (await cacheState(page)).names;

  server.root = buildB;
  const state = await page.evaluate(async () => {
    const registration = (await navigator.serviceWorker.getRegistration())!;
    await registration.update();
    const next = registration.installing ?? registration.waiting;
    if (!next) return 'unchanged';
    await new Promise<void>((done) => {
      const settled = () => {
        if (next.state === 'activated' || next.state === 'redundant') done();
      };
      next.addEventListener('statechange', settled);
      settled();
    });
    return next.state;
  });
  await page.reload();

  expect(state).toBe('activated');
  await expect(page.locator('#root')).not.toBeEmpty();
  await expect.poll(async () => (await cacheState(page)).paths).toContain(entryScript);
  const { names } = await cacheState(page);
  expect(names).toEqual(['parkio-app-shell-b2b2b2b2b2b2b2b2']);
  expect(names).not.toContain(cacheA);
});
