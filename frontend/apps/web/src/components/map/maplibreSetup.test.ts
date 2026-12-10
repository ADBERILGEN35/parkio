import { afterEach, describe, expect, it, vi } from 'vitest';
import { isChunkLoadError } from '@/lib/chunkReload';
import { MapWorkerUnavailableError, assertMapWorker, canStartMapWorker } from './maplibreSetup';

/** What a stubbed browser was asked for: each address, and how many workers it started. */
const asked = { addresses: [] as string[], started: 0 };

function parses(address: string) {
  try {
    new URL(address);
    return true;
  } catch {
    return false;
  }
}

/** Stops at an address that cannot be parsed, as every browser does; otherwise starts a worker. */
function startAt(url: string | URL) {
  asked.addresses.push(String(url));
  if (!parses(String(url))) throw new DOMException(`The URL '${String(url)}' is invalid.`, 'SyntaxError');
  asked.started += 1;
}

/** A browser with module workers: it reads the worker's type, then looks at the address. */
class ModuleWorkers {
  constructor(url: string | URL, options?: WorkerOptions) {
    void options?.type;
    startAt(url);
  }
  terminate() {}
}

/** A browser that does not read the worker's type: it would run the file as a classic script. */
class TypeNotRead {
  constructor(url: string | URL, options?: WorkerOptions) {
    void options?.name;
    startAt(url);
  }
  terminate() {}
}

/** A browser that reads the worker's type and refuses a module worker. */
class ModuleRefused {
  constructor(url: string | URL, options?: WorkerOptions) {
    if (options?.type === 'module') throw new TypeError('Module scripts are not supported on DedicatedWorker yet.');
    startAt(url);
  }
  terminate() {}
}

/** A browser of its own for each test: the answer is kept for as long as `Worker` stays the same. */
function stubBrowser(kind: typeof ModuleWorkers | typeof TypeNotRead | typeof ModuleRefused) {
  vi.stubGlobal('Worker', class extends kind {});
}

afterEach(() => {
  vi.unstubAllGlobals();
  asked.addresses = [];
  asked.started = 0;
});

describe("whether the browser can start the map's worker (D-F3a)", () => {
  it('says yes for a browser with module workers, asking at an address that cannot be fetched', () => {
    stubBrowser(ModuleWorkers);

    expect(canStartMapWorker()).toBe(true);
    expect(asked.addresses).toHaveLength(1);
    expect(parses(asked.addresses[0])).toBe(false);
    expect(asked.started).toBe(0);
    expect(() => assertMapWorker()).not.toThrow();
  });

  it("says yes for a browser that reads the type and starts without looking at the address (the tests' stand-in)", () => {
    vi.stubGlobal(
      'Worker',
      class {
        constructor(_url: string | URL, options?: WorkerOptions) {
          void options?.type;
        }
        terminate() {}
      },
    );

    expect(canStartMapWorker()).toBe(true);
  });

  it("says no for a browser that does not read the worker's type", () => {
    stubBrowser(TypeNotRead);

    expect(canStartMapWorker()).toBe(false);
    expect(asked.started).toBe(0);
  });

  it('says no for a browser that refuses a module worker', () => {
    stubBrowser(ModuleRefused);

    expect(canStartMapWorker()).toBe(false);
    expect(asked.addresses).toEqual([]);
  });

  it('says no where the browser has no Worker at all, also as the first question of a page', async () => {
    vi.stubGlobal('Worker', undefined);
    // A fresh module: no answer is kept from an earlier test.
    vi.resetModules();
    const fresh = await import('./maplibreSetup');

    expect(fresh.canStartMapWorker()).toBe(false);
    expect(() => fresh.assertMapWorker()).toThrow(fresh.MapWorkerUnavailableError);
    expect(canStartMapWorker()).toBe(false);
  });

  it('asks once per page', () => {
    stubBrowser(ModuleWorkers);

    canStartMapWorker();
    canStartMapWorker();
    expect(canStartMapWorker()).toBe(true);
    expect(asked.addresses).toHaveLength(1);
  });

  it('gives the small maps a named error that is not taken for a missing file', () => {
    stubBrowser(TypeNotRead);

    let thrown: unknown;
    try {
      assertMapWorker();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MapWorkerUnavailableError);
    expect(thrown).toHaveProperty('name', 'MapWorkerUnavailableError');
    expect(String(thrown)).toContain("This browser cannot start the map's worker, a module worker");
    expect(isChunkLoadError(thrown)).toBe(false);
  });
});
