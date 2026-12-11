import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerServiceWorker, serviceWorkerMode, WORKER_CACHE_PREFIX } from './registerServiceWorker';

/**
 * D-F2 (E2E-WE-18): what the page does about the service worker in each VITE_SERVICE_WORKER_MODE.
 * main.tsx awaits its imports before it calls registerServiceWorker, and the window's load event
 * usually fires before that, so a page that only waited for the event never registered the worker.
 */

let readyState: DocumentReadyState;
let registrations: Array<{ unregister: ReturnType<typeof vi.fn> }>;
let cacheNames: string[];
const register = vi.fn();
const getRegistrations = vi.fn();
const deleteCache = vi.fn();

/** Lets the promise chains the call started run to their end. */
const settle = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  readyState = 'complete';
  registrations = [];
  cacheNames = [];
  register.mockReset().mockResolvedValue({});
  getRegistrations.mockReset().mockImplementation(async () => registrations);
  deleteCache.mockReset().mockImplementation(async (name: string) => {
    cacheNames = cacheNames.filter((cached) => cached !== name);
    return true;
  });
  Object.defineProperty(document, 'readyState', { configurable: true, get: () => readyState });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register, getRegistrations },
  });
  vi.stubGlobal('caches', { keys: async () => [...cacheNames], delete: deleteCache });
});

afterEach(() => {
  // The own properties shadow jsdom's; deleting them brings jsdom's back.
  delete (document as { readyState?: unknown }).readyState;
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('registerServiceWorker', () => {
  it('registers the worker at once when the page has already loaded (E2E-WE-18)', async () => {
    registerServiceWorker('on', true);
    await settle();

    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith('/sw.js');
  });

  it('registers the worker once, when the page finishes loading', async () => {
    readyState = 'interactive';
    registerServiceWorker('on', true);
    await settle();
    expect(register).not.toHaveBeenCalled();

    readyState = 'complete';
    window.dispatchEvent(new Event('load'));
    window.dispatchEvent(new Event('load'));
    await settle();

    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith('/sw.js');
  });

  it('registers nothing and removes nothing when the mode is off', async () => {
    registrations = [{ unregister: vi.fn() }];
    cacheNames = [`${WORKER_CACHE_PREFIX}0123456789abcdef`];

    registerServiceWorker('off', true);
    window.dispatchEvent(new Event('load'));
    await settle();

    expect(register).not.toHaveBeenCalled();
    expect(getRegistrations).not.toHaveBeenCalled();
    expect(registrations[0].unregister).not.toHaveBeenCalled();
    expect(deleteCache).not.toHaveBeenCalled();
  });

  it('removes every registration and the worker’s caches, and registers nothing, when the mode is unregister', async () => {
    registrations = [{ unregister: vi.fn().mockResolvedValue(true) }, { unregister: vi.fn().mockResolvedValue(true) }];
    cacheNames = [`${WORKER_CACHE_PREFIX}0123456789abcdef`, `${WORKER_CACHE_PREFIX}fedcba9876543210`, 'another-cache'];

    registerServiceWorker('unregister', true);
    window.dispatchEvent(new Event('load'));
    await settle();

    expect(register).not.toHaveBeenCalled();
    for (const registration of registrations) expect(registration.unregister).toHaveBeenCalledTimes(1);
    expect(cacheNames).toEqual(['another-cache']);
  });

  it('still deletes the worker’s caches when one registration cannot be removed, and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failure = new Error('unregister failed');
    registrations = [{ unregister: vi.fn().mockRejectedValue(failure) }, { unregister: vi.fn().mockResolvedValue(true) }];
    cacheNames = [`${WORKER_CACHE_PREFIX}0123456789abcdef`, 'another-cache'];

    registerServiceWorker('unregister', true);
    await settle();

    for (const registration of registrations) expect(registration.unregister).toHaveBeenCalledTimes(1);
    expect(cacheNames).toEqual(['another-cache']);
    expect(warn).toHaveBeenCalledWith('[pwa] Service worker removal failed', failure);
  });

  it('still removes every registration and the other caches when one cache cannot be deleted, and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failure = new Error('delete failed');
    registrations = [{ unregister: vi.fn().mockResolvedValue(true) }];
    cacheNames = [`${WORKER_CACHE_PREFIX}0123456789abcdef`, `${WORKER_CACHE_PREFIX}fedcba9876543210`];
    deleteCache.mockImplementationOnce(async () => {
      throw failure;
    });

    registerServiceWorker('unregister', true);
    await settle();

    expect(registrations[0]!.unregister).toHaveBeenCalledTimes(1);
    expect(cacheNames).toEqual([`${WORKER_CACHE_PREFIX}0123456789abcdef`]);
    expect(warn).toHaveBeenCalledWith('[pwa] Service worker removal failed', failure);
  });

  it('does nothing in a development build, whatever the mode', async () => {
    registrations = [{ unregister: vi.fn() }];

    registerServiceWorker('on', false);
    registerServiceWorker('unregister', false);
    window.dispatchEvent(new Event('load'));
    await settle();

    expect(register).not.toHaveBeenCalled();
    expect(getRegistrations).not.toHaveBeenCalled();
  });

  it('does nothing in a browser without service workers', async () => {
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;

    expect(() => registerServiceWorker('on', true)).not.toThrow();
    expect(() => registerServiceWorker('unregister', true)).not.toThrow();
  });

  it('warns when the registration fails, without throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    register.mockRejectedValue(new Error('refused'));

    registerServiceWorker('on', true);
    await settle();

    expect(warn).toHaveBeenCalledWith('[pwa] Service worker registration failed', expect.any(Error));
  });

  it('takes the mode and the build kind from the build by default', async () => {
    vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_SERVICE_WORKER_MODE', 'on');

    registerServiceWorker();
    await settle();

    expect(register).toHaveBeenCalledWith('/sw.js');
  });
});

describe('serviceWorkerMode', () => {
  it('reads on and unregister, and anything else, unset included, as off', () => {
    expect(serviceWorkerMode('on')).toBe('on');
    expect(serviceWorkerMode('unregister')).toBe('unregister');
    expect(serviceWorkerMode('off')).toBe('off');
    expect(serviceWorkerMode(undefined)).toBe('off');
    expect(serviceWorkerMode('')).toBe('off');
    expect(serviceWorkerMode('ON')).toBe('off');
  });
});
