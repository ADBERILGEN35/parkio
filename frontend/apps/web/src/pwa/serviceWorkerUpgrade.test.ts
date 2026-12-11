import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { UNREGISTER_WORKER } from '../../vite-plugins/serviceWorkerVersion';

/**
 * CL-F39.3 and D-F2: public/sw.js across two builds, and the worker an `unregister` build ships in
 * its place. A worker runs in a fake service-worker global (Cache Storage, fetch, events) shared by
 * every build, like a browser that keeps its caches while a new release installs. Builds stamp the
 * version placeholder the way vite.config.ts does; a worker without the placeholder is the same
 * file for every build.
 */

const swSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../public/sw.js'),
  'utf8',
);
const ORIGIN = 'https://app.parkio.test';

type Handler = (event: Record<string, unknown>) => void;

class FakeCacheStorage {
  readonly stores = new Map<string, Map<string, Response>>();
  /** What `cache.add` was given: the URL and the request's HTTP-cache mode. */
  readonly added: Array<{ url: string; cache: string | undefined }> = [];
  /** Makes every `caches.delete` fail, like a browser that cannot delete a cache in use. */
  failDeletes = false;

  async open(name: string) {
    if (!this.stores.has(name)) this.stores.set(name, new Map());
    const store = this.stores.get(name)!;
    return {
      add: async (input: FakeRequest | string) => {
        this.added.push({ url: absolute(input), cache: typeof input === 'string' ? undefined : input.cache });
        store.set(absolute(input), await network(absolute(input)));
      },
      addAll: async (urls: string[]) => {
        for (const url of urls) {
          store.set(absolute(url), await network(absolute(url)));
        }
      },
      match: async (request: Request | string) => store.get(absolute(request))?.clone(),
      put: async (request: Request | string, response: Response) => {
        store.set(absolute(request), response);
      },
    };
  }

  async keys() {
    return [...this.stores.keys()];
  }

  async has(name: string) {
    return this.stores.has(name);
  }

  async delete(name: string) {
    if (this.failDeletes) throw new DOMException('the cache is in use', 'InvalidStateError');
    return this.stores.delete(name);
  }

  async match(request: Request | string) {
    for (const store of this.stores.values()) {
      const hit = store.get(absolute(request));
      if (hit) return hit.clone();
    }
    return undefined;
  }

  cachedUrls() {
    return [...this.stores.values()].flatMap((store) => [...store.keys()]).sort();
  }
}

let online = true;

/** The worker's `new Request(url, init)`: the URL against the worker's origin, and its cache mode. */
class FakeRequest {
  readonly url: string;
  readonly cache: string | undefined;

  constructor(url: string, init: { cache?: string } = {}) {
    this.url = absolute(url);
    this.cache = init.cache;
  }
}

function absolute(input: Request | FakeRequest | string) {
  return new URL(typeof input === 'string' ? input : input.url, ORIGIN).toString();
}

async function network(input: Request | FakeRequest | string): Promise<Response> {
  if (!online) throw new TypeError('offline');
  return new Response(`body of ${new URL(absolute(input)).pathname}`, { status: 200 });
}

interface RequestInit {
  mode?: RequestMode;
  method?: string;
  headers?: HeadersInit;
}

/** Installs and activates one build's worker; returns ways to send it requests. */
async function installWorker(caches: FakeCacheStorage, source: string) {
  const handlers = new Map<string, Handler>();
  let unregistered = false;
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    skipWaiting: () => undefined,
    clients: { claim: () => undefined },
    registration: {
      unregister: async () => {
        unregistered = true;
        return true;
      },
    },
  };
  runInNewContext(source, {
    self,
    caches,
    fetch: (input: Request | string) => network(input),
    Request: FakeRequest,
    URL,
    Promise,
    console,
  });
  for (const type of ['install', 'activate']) {
    const pending: Promise<unknown>[] = [];
    handlers.get(type)!({ waitUntil: (promise: Promise<unknown>) => pending.push(promise) });
    await Promise.all(pending);
  }
  /** The worker's own answer to a GET, or undefined when it leaves the request to the browser. */
  const dispatch = (path: string, { mode = 'no-cors', method = 'GET', headers = {} }: RequestInit) => {
    let answer: Promise<Response | undefined> | undefined;
    handlers.get('fetch')?.({
      request: { url: absolute(path), method, mode, headers: new Headers(headers) },
      respondWith: (promise: Promise<Response | undefined>) => {
        answer = promise;
      },
    });
    return answer;
  };
  return {
    /** What the page gets: the worker's answer, or the network's when the worker leaves it alone. */
    request: async (path: string, init: RequestInit = {}) => {
      const answer = dispatch(path, init);
      return answer ? await answer : await network(path);
    },
    /** Whether the worker answers the request itself. */
    answers: (path: string, init: RequestInit = {}) => {
      const answer = dispatch(path, init);
      void answer?.catch(() => undefined);
      return answer !== undefined;
    },
    handles: (type: string) => handlers.has(type),
    unregistered: () => unregistered,
  };
}

const installBuild = (caches: FakeCacheStorage, version: string) =>
  installWorker(caches, swSource.replaceAll('__PARKIO_SW_VERSION__', version));

describe('service worker across releases', () => {
  it('drops the previous build’s hashed assets after an upgrade', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    const buildA = await installBuild(caches, 'build-a');
    await buildA.request('/assets/app-AAAA1111.js');
    expect(caches.cachedUrls()).toContain(`${ORIGIN}/assets/app-AAAA1111.js`);

    const buildB = await installBuild(caches, 'build-b');
    await buildB.request('/assets/app-BBBB2222.js');

    expect(caches.cachedUrls()).not.toContain(`${ORIGIN}/assets/app-AAAA1111.js`);
    expect(caches.cachedUrls()).toContain(`${ORIGIN}/assets/app-BBBB2222.js`);
    expect(caches.stores.size).toBe(1);
  });

  it('keeps the offline shell working after an upgrade', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    await installBuild(caches, 'build-a');
    const buildB = await installBuild(caches, 'build-b');

    online = false;
    const page = await buildB.request('/explore', { mode: 'navigate' });

    expect(await page!.text()).toBe('body of /offline.html');
    online = true;
  });

  it('gives an e-mail link opened offline the offline page too (WX-22)', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    const build = await installBuild(caches, 'build-a');

    online = false;
    for (const path of ['/verify-email?token=abc', '/reset-password?token=abc', '/login']) {
      const page = await build.request(path, { mode: 'navigate' });
      expect(await page!.text()).toBe('body of /offline.html');
    }
    online = true;
  });

  it('caches assets only under their plain path', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    const build = await installBuild(caches, 'build-a');
    await build.request('/assets/app-AAAA1111.js?v=1');
    await build.request('/assets/app-AAAA1111.js?v=2');

    expect(caches.cachedUrls().filter((url) => url.includes('/assets/'))).toEqual([]);
  });

  it('keeps nothing but the offline page from its install (WAUTH-16)', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    await installBuild(caches, 'build-a');

    expect(caches.cachedUrls()).toEqual([`${ORIGIN}/offline.html`]);
  });

  it('answers navigations and versioned build files', async () => {
    online = true;
    const build = await installBuild(new FakeCacheStorage(), 'build-a');

    expect(build.answers('/map', { mode: 'navigate' })).toBe(true);
    expect(build.answers('/assets/app-AAAA1111.js')).toBe(true);
  });

  it('leaves API calls, other origins and every unversioned file to the browser (D-F2)', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    const build = await installBuild(caches, 'build-a');
    const before = caches.cachedUrls();

    const untouched: Array<[string, RequestInit]> = [
      ['/api/v1/spots/nearby?lat=1&lng=2', { mode: 'cors' }],
      ['/api/v1/auth/me', { mode: 'cors', headers: { Authorization: 'Bearer fixture' } }],
      ['/api/v1/spots', { mode: 'cors', method: 'POST' }],
      ['https://api.parkio.test/api/v1/spots/nearby', { mode: 'cors' }],
      ['https://tiles.example.test/10/1/2.pbf', { mode: 'cors' }],
      ['https://app.parkio.test.example/assets/app-AAAA1111.js', {}],
      ['/manifest.webmanifest', { mode: 'cors' }],
      ['/icons/parkio-icon.svg', {}],
      ['/robots.txt', {}],
      ['/assets/app-AAAA1111.js?v=1', {}],
    ];
    for (const [path, init] of untouched) {
      expect(build.answers(path, init), path).toBe(false);
    }
    expect(caches.cachedUrls()).toEqual(before);
  });

  it('leaves a navigation to the API to the browser, online or offline (D-F2)', async () => {
    online = true;
    const build = await installBuild(new FakeCacheStorage(), 'build-a');

    expect(build.answers('/api/v1/auth/oauth2/callback?code=abc', { mode: 'navigate' })).toBe(false);
    expect(build.answers('/api', { mode: 'navigate' })).toBe(false);
    online = false;
    expect(build.answers('/api/v1/auth/verify-email?token=abc', { mode: 'navigate' })).toBe(false);
    online = true;
  });
});

describe('the worker of an unregister build (D-F2 kill switch)', () => {
  it('deletes the worker’s caches and unregisters itself once it is active, and answers nothing', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    const buildA = await installBuild(caches, 'build-a');
    await buildA.request('/assets/app-AAAA1111.js');
    await caches.open('another-cache');

    const killSwitch = await installWorker(caches, UNREGISTER_WORKER);

    expect([...caches.stores.keys()]).toEqual(['another-cache']);
    expect(killSwitch.unregistered()).toBe(true);
    expect(killSwitch.handles('fetch')).toBe(false);
  });

  it('unregisters itself even when a cache cannot be deleted', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    await installBuild(caches, 'build-a');
    caches.failDeletes = true;

    const killSwitch = await installWorker(caches, UNREGISTER_WORKER);

    expect(killSwitch.unregistered()).toBe(true);
  });
});

describe('a worker whose caches the page of an unregister build deleted (D-F2)', () => {
  it('still serves the build files from the network, and fills no cache again', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    const buildA = await installBuild(caches, 'build-a');
    await buildA.request('/assets/app-AAAA1111.js');
    // The page removed the registration and deleted the caches; the old worker still controls the
    // tab until it closes, and the tab loads a lazy chunk.
    for (const name of await caches.keys()) await caches.delete(name);

    const response = await buildA.request('/assets/lazy-CCCC3333.js');

    expect(await response?.text()).toBe('body of /assets/lazy-CCCC3333.js');
    expect(caches.stores.size).toBe(0);
  });
});

describe('the offline page a worker keeps (D-F2)', () => {
  it('is fetched past the browser’s HTTP cache when the worker installs', async () => {
    online = true;
    const caches = new FakeCacheStorage();

    await installBuild(caches, 'build-a');

    expect(caches.added).toEqual([{ url: `${ORIGIN}/offline.html`, cache: 'reload' }]);
  });
});
