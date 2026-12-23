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
  /** Makes every `caches.delete` fail, like a browser that cannot delete a cache in use. */
  failDeletes = false;
  /** Makes every write fail, like a device that has run out of room. */
  full = false;
  /** How often a file was kept. */
  writes = 0;
  /** Makes these calls fail, like a browser profile with a damaged cache. */
  readonly broken = new Set<'has' | 'open' | 'match'>();

  private refuse(call: 'has' | 'open' | 'match') {
    if (this.broken.has(call)) throw new DOMException(`${call} failed`, 'UnknownError');
  }

  async open(name: string) {
    this.refuse('open');
    if (!this.stores.has(name)) this.stores.set(name, new Map());
    const store = this.stores.get(name)!;
    return {
      add: async (input: FakeRequest | string) => {
        const response = await network(input);
        if (!response.ok) throw new TypeError(`${absolute(input)}: ${response.status}`);
        if (this.full) throw new DOMException('no room left', 'QuotaExceededError');
        store.set(absolute(input), response);
      },
      match: async (request: Request | string) => {
        this.refuse('match');
        return store.get(absolute(request))?.clone();
      },
      put: async (request: Request | string, response: Response) => {
        if (this.full) throw new DOMException('no room left', 'QuotaExceededError');
        this.writes += 1;
        store.set(absolute(request), response);
      },
    };
  }

  async keys() {
    return [...this.stores.keys()];
  }

  async has(name: string) {
    this.refuse('has');
    return this.stores.has(name);
  }

  async delete(name: string) {
    if (this.failDeletes) throw new DOMException('the cache is in use', 'InvalidStateError');
    return this.stores.delete(name);
  }

  async match(request: Request | string) {
    this.refuse('match');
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
/** The status of the server's answers, and what a worker asked for: the URL and the HTTP-cache mode. */
let status = 200;
/** Ends every answer in the middle, like a connection that is lost during a download. */
let breaksOff = false;
const requested: Array<{ url: string; cache: string | undefined }> = [];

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
  requested.push({ url: absolute(input), cache: typeof input === 'string' ? undefined : input.cache });
  if (!online) throw new TypeError('offline');
  if (breaksOff) {
    return new Response(new ReadableStream({ pull: (body) => body.error(new TypeError('connection lost')) }));
  }
  return new Response(`body of ${new URL(absolute(input)).pathname}`, { status });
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

describe('a device that refuses the worker its storage (RVW-1)', () => {
  it('still hands the page every file that the server delivers when there is no room to keep it', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    const build = await installBuild(caches, 'build-a');
    await build.request('/assets/app-AAAA1111.js');
    caches.full = true;

    const fresh = await build.request('/assets/lazy-CCCC3333.js');
    requested.length = 0;
    const kept = await build.request('/assets/app-AAAA1111.js');

    expect(requested).toEqual([]);
    expect(await fresh?.text()).toBe('body of /assets/lazy-CCCC3333.js');
    expect(await kept?.text()).toBe('body of /assets/app-AAAA1111.js');
    expect(caches.cachedUrls()).not.toContain(`${ORIGIN}/assets/lazy-CCCC3333.js`);
  });

  it.each(['has', 'open', 'match'] as const)('answers from the network when `%s` fails', async (call) => {
    online = true;
    const caches = new FakeCacheStorage();
    const build = await installBuild(caches, 'build-a');
    caches.broken.add(call);

    const response = await build.request('/assets/app-AAAA1111.js');

    expect(await response?.text()).toBe('body of /assets/app-AAAA1111.js');
  });

  it('installs a new release without writing, so that it can replace a worker that fails there', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    await installBuild(caches, 'build-a');
    caches.full = true;

    const buildB = await installBuild(caches, 'build-b');
    const response = await buildB.request('/assets/app-BBBB2222.js');

    expect(await response?.text()).toBe('body of /assets/app-BBBB2222.js');
    expect(await caches.keys()).not.toContain('parkio-app-shell-build-a');
  });

  it('keeps the offline page after all once the files of the old release have made room', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    await installBuild(caches, 'build-a');
    caches.full = true;
    const remove = caches.delete.bind(caches);
    caches.delete = async (name: string) => {
      caches.full = false;
      return remove(name);
    };
    requested.length = 0;

    await installBuild(caches, 'build-b');

    expect(caches.cachedUrls()).toEqual([`${ORIGIN}/offline.html`]);
    expect(requested).toHaveLength(1);
  });

  it('installs where the cache cannot even be opened', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    caches.broken.add('open');

    const build = await installBuild(caches, 'build-a');

    expect(await (await build.request('/map', { mode: 'navigate' }))?.text()).toBe('body of /map');
  });

  it('passes on what the server or the connection says, and keeps no error', async () => {
    const caches = new FakeCacheStorage();
    const build = await installBuild(caches, 'build-a');

    status = 404;
    expect((await build.request('/assets/gone-DDDD4444.js'))?.status).toBe(404);
    status = 200;
    expect(caches.cachedUrls()).toEqual([`${ORIGIN}/offline.html`]);
    online = false;
    await expect(build.request('/assets/app-AAAA1111.js')).rejects.toThrow('offline');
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

  it('fills no cache again with a file that was on its way when they were deleted', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    const buildA = await installBuild(caches, 'build-a');
    requested.length = 0;

    const answer = buildA.request('/assets/lazy-CCCC3333.js');
    while (requested.length === 0) await Promise.resolve();
    for (const name of await caches.keys()) await caches.delete(name);

    expect(await (await answer)?.text()).toBe('body of /assets/lazy-CCCC3333.js');
    expect(caches.stores.size).toBe(0);
  });
});

describe('the offline page a worker keeps (D-F2)', () => {
  it('is fetched past the browser’s HTTP cache when the worker installs', async () => {
    online = true;
    const caches = new FakeCacheStorage();
    requested.length = 0;

    await installBuild(caches, 'build-a');

    expect(requested).toEqual([{ url: `${ORIGIN}/offline.html`, cache: 'reload' }]);
    expect(caches.writes).toBe(1);
    expect(caches.cachedUrls()).toEqual([`${ORIGIN}/offline.html`]);
  });

  it('keeps the old worker when the page cannot be downloaded: the browser tries the update again', async () => {
    const caches = new FakeCacheStorage();

    online = false;
    await expect(installBuild(caches, 'build-a')).rejects.toThrow('offline');
    online = true;
    status = 503;
    await expect(installBuild(caches, 'build-a')).rejects.toThrow('/offline.html: 503');
    status = 200;
    breaksOff = true;
    await expect(installBuild(caches, 'build-a')).rejects.toThrow('connection lost');
    breaksOff = false;

    expect(caches.cachedUrls()).toEqual([]);
  });
});
