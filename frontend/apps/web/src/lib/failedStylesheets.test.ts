import { fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const MAP_CSS = 'http://localhost:3000/assets/maplibre-gl-test.css';

/** What Vite's preload rejects with when a chunk's stylesheet cannot be fetched. */
const stylesheetError = (href = MAP_CSS) => new Error(`Unable to preload CSS for ${href}`);

/** What Vite leaves in the page: the failed link, which its preload never asks for again. */
function leaveFailedLink(href = MAP_CSS) {
  const failed = Object.assign(document.createElement('link'), { rel: 'stylesheet', href });
  document.head.append(failed);
  return failed;
}

function stylesheets(href = MAP_CSS) {
  return [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter(
    (link) => link.href === href,
  );
}

/** The failures are kept for the page's life: each test starts with none. */
async function freshChunkReload() {
  vi.resetModules();
  return import('./chunkReload');
}

/** Lets the promise chain of an import run as far as it can. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  document.head.querySelectorAll('link').forEach((link) => link.remove());
});

describe('withFailedStylesheets', () => {
  it('runs an import as it is while no stylesheet has failed', async () => {
    const { withFailedStylesheets } = await freshChunkReload();
    const load = vi.fn().mockResolvedValue('map');

    await expect(withFailedStylesheets(load)()).resolves.toBe('map');

    expect(load).toHaveBeenCalledTimes(1);
    expect(document.head.querySelectorAll('link')).toHaveLength(0);
  });

  it('asks again for a stylesheet that failed in another map import, before the next map loads', async () => {
    const { withFailedStylesheets } = await freshChunkReload();
    const failed = leaveFailedLink();
    await expect(withFailedStylesheets(() => Promise.reject(stylesheetError()))()).rejects.toThrow(
      /Unable to preload CSS/,
    );

    // Another map, whose own files would load: Vite would skip the stylesheet it already asked for.
    const load = vi.fn().mockResolvedValue('full-page map');
    const result = withFailedStylesheets(load)();
    await settle();
    const [request] = stylesheets();
    expect(stylesheets()).toHaveLength(1);
    expect(request).not.toBe(failed);
    expect(failed.isConnected).toBe(false);
    expect(load).not.toHaveBeenCalled();

    fireEvent.load(request);
    await expect(result).resolves.toBe('full-page map');
    expect(load).toHaveBeenCalledTimes(1);

    // The stylesheet is in the page now: the next import asks for nothing.
    await expect(withFailedStylesheets(load)()).resolves.toBe('full-page map');
    expect(stylesheets()).toEqual([request]);
  });

  it('fails the import, without loading the map, when the stylesheet fails again', async () => {
    const { withFailedStylesheets } = await freshChunkReload();
    leaveFailedLink();
    await expect(withFailedStylesheets(() => Promise.reject(stylesheetError()))()).rejects.toThrow();

    const load = vi.fn().mockResolvedValue('full-page map');
    const result = withFailedStylesheets(load)();
    await settle();
    fireEvent.error(stylesheets()[0]);
    await expect(result).rejects.toThrow(`Unable to preload CSS for ${MAP_CSS}`);
    expect(load).not.toHaveBeenCalled();

    // Still remembered: the import after that asks once more.
    const next = withFailedStylesheets(load)();
    await settle();
    expect(stylesheets()).toHaveLength(1);
    fireEvent.load(stylesheets()[0]);
    await expect(next).resolves.toBe('full-page map');
  });

  it('lets two imports that meet wait for the same request', async () => {
    const { withFailedStylesheets } = await freshChunkReload();
    leaveFailedLink();
    await expect(withFailedStylesheets(() => Promise.reject(stylesheetError()))()).rejects.toThrow();

    // A retry in a small map's box, and a full-page map opened before the stylesheet has answered.
    const retry = withFailedStylesheets(() => Promise.resolve('small map'))();
    const page = withFailedStylesheets(() => Promise.resolve('full-page map'))();
    await settle();
    expect(stylesheets()).toHaveLength(1);

    fireEvent.load(stylesheets()[0]);
    await expect(retry).resolves.toBe('small map');
    await expect(page).resolves.toBe('full-page map');
  });

  it('fails both imports that wait for the same request when it fails', async () => {
    const { withFailedStylesheets } = await freshChunkReload();
    leaveFailedLink();
    await expect(withFailedStylesheets(() => Promise.reject(stylesheetError()))()).rejects.toThrow();

    const smallMap = vi.fn().mockResolvedValue('small map');
    const fullPageMap = vi.fn().mockResolvedValue('full-page map');
    const retry = withFailedStylesheets(smallMap)();
    const page = withFailedStylesheets(fullPageMap)();
    await settle();
    expect(stylesheets()).toHaveLength(1);

    fireEvent.error(stylesheets()[0]);
    await expect(retry).rejects.toThrow(`Unable to preload CSS for ${MAP_CSS}`);
    await expect(page).rejects.toThrow(`Unable to preload CSS for ${MAP_CSS}`);
    expect(smallMap).not.toHaveBeenCalled();
    expect(fullPageMap).not.toHaveBeenCalled();
  });

  it('remembers only a failure that names a stylesheet', async () => {
    const { withFailedStylesheets } = await freshChunkReload();
    // What Vite leaves in the page for the script: a module preload, not a stylesheet to ask for.
    const script = Object.assign(document.createElement('link'), { rel: 'modulepreload', href: '/assets/SpotMap.js' });
    document.head.append(script);
    await expect(withFailedStylesheets(() => Promise.reject(new Error('WebGL context lost')))()).rejects.toThrow(
      'WebGL context lost',
    );
    const scriptError = new TypeError('Failed to fetch dynamically imported module: /assets/SpotMap.js');
    await expect(withFailedStylesheets(() => Promise.reject(scriptError))()).rejects.toBe(scriptError);

    // The next import runs at once and adds nothing to the page.
    const load = vi.fn().mockResolvedValue('map');
    const result = withFailedStylesheets(load)();
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect([...document.head.querySelectorAll('link')]).toEqual([script]);
    await expect(result).resolves.toBe('map');
  });

  it('asks again with a new link when the failed one is no longer in the page', async () => {
    const { withFailedStylesheets } = await freshChunkReload();
    await expect(withFailedStylesheets(() => Promise.reject(stylesheetError()))()).rejects.toThrow();

    const load = vi.fn().mockResolvedValue('map');
    const result = withFailedStylesheets(load)();
    await settle();
    const [request] = stylesheets();
    expect(request).toBeDefined();
    // As Vite asks for a stylesheet.
    expect(request.getAttribute('crossorigin')).toBe('');
    expect(load).not.toHaveBeenCalled();

    fireEvent.load(request);
    await expect(result).resolves.toBe('map');
    // Answered: the next import asks for nothing.
    await expect(withFailedStylesheets(load)()).resolves.toBe('map');
    expect(stylesheets()).toEqual([request]);
  });
});
