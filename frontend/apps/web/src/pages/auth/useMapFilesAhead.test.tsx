import { act, cleanup, renderHook, screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import type { HtmlTagDescriptor, Rollup } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSanitizedLoginReturnSearch } from '@/auth/redirect';
import { LoginPage } from '@/pages/LoginPage';
import { server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { mapFilesTemplate } from '../../../vite-plugins/bootAssets';
import { useMapFilesAhead } from './useMapFilesAhead';

const src = '/repo/frontend/apps/web/src';
const chunk = (fileName: string, moduleIds: string[], importedCss: string[] = []) => ({
  type: 'chunk',
  fileName,
  moduleIds,
  imports: [],
  dynamicImports: [],
  viteMetadata: { importedCss: new Set(importedCss), importedAssets: new Set() },
});
/** A build with a start-up file, the map page and the map on it, as far as the template needs it. */
const ENTRY = { ...chunk('assets/app-1.js', []), imports: ['assets/main-1.js'] } as unknown as Rollup.OutputChunk;
const BUILD = {
  'assets/main-1.js': chunk('assets/main-1.js', [`${src}/main.tsx`]),
  'assets/MapPage-1.js': chunk('assets/MapPage-1.js', [`${src}/pages/MapPage.tsx`]),
  'assets/NearbySpotsMap-1.js': chunk('assets/NearbySpotsMap-1.js', [`${src}/components/map/NearbySpotsMap.tsx`], [
    'assets/maplibre-1.css',
  ]),
} as unknown as Rollup.OutputBundle;
const MAP_FILES = ['/assets/MapPage-1.js', '/assets/NearbySpotsMap-1.js', '/assets/maplibre-1.css'];

/** Puts a tag of the build into the page, as Vite writes it into the HTML. */
function write({ tag, attrs, children }: HtmlTagDescriptor, parent: Node) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs ?? {})) element.setAttribute(name, value === true ? '' : String(value));
  const inside = element instanceof HTMLTemplateElement ? element.content : element;
  for (const child of Array.isArray(children) ? children : []) write(child, inside);
  parent.appendChild(element);
}

const links = () => [...document.head.querySelectorAll<HTMLLinkElement>('link')];
const fetched = () => links().map((link) => link.getAttribute('href')).sort();

let idle: (() => void) | undefined;

beforeEach(() => {
  write(mapFilesTemplate(BUILD, ENTRY, '/'), document.head);
  vi.stubGlobal('requestIdleCallback', (run: () => void) => {
    idle = run;
    return 7;
  });
  vi.stubGlobal('cancelIdleCallback', (handle: number) => {
    if (handle === 7) idle = undefined;
  });
  vi.spyOn(DOMTokenList.prototype, 'supports').mockImplementation((token) => token === 'prefetch');
});

afterEach(() => {
  // While the stand-ins are still there: leaving the page takes the idle callback back.
  cleanup();
  idle = undefined;
  document.head.querySelectorAll('template, link').forEach((element) => element.remove());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubConnection(connection: { saveData: boolean }) {
  vi.stubGlobal('navigator', Object.create(navigator, { connection: { value: connection } }));
}

function renderSignIn(address: string) {
  return renderWithProviders(
    <Routes>
      <Route path="/login" element={<LoginPage />} />
    </Routes>,
    { initialEntries: [address] },
  );
}

describe('the map page is fetched while the visitor signs in (PF-8)', () => {
  it('on the sign-in page, once the browser is idle, and without a request of the map page', async () => {
    const asked: string[] = [];
    server.events.on('request:start', ({ request }) => asked.push(new URL(request.url).pathname));

    renderSignIn('/login');
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(fetched()).toEqual([]);

    act(() => idle?.());
    expect(fetched()).toEqual(MAP_FILES);
    // `crossorigin` as Vite's own links have it, so that the browser's cache answers the imports later.
    expect(links().map((link) => [link.rel, link.getAttribute('crossorigin')])).toEqual(MAP_FILES.map(() => ['prefetch', '']));
    expect(asked.filter((path) => !path.endsWith('/auth/registration-mode'))).toEqual([]);
    server.events.removeAllListeners();
  });

  it('not when another page comes after the sign-in', async () => {
    renderSignIn(`/login${createSanitizedLoginReturnSearch('/profile')}`);
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();

    expect(idle).toBeUndefined();
  });

  it('not for a visitor who asked the browser to save data', () => {
    stubConnection({ saveData: true });
    renderHook(() => useMapFilesAhead(true));

    expect(idle).toBeUndefined();
  });

  it('not once the visitor has left the page before the browser was idle', () => {
    const { unmount } = renderHook(() => useMapFilesAhead(true));
    expect(idle).toBeDefined();
    unmount();

    expect(idle).toBeUndefined();
  });

  it('after two seconds in a browser without an idle callback', () => {
    vi.stubGlobal('requestIdleCallback', undefined);
    vi.useFakeTimers();
    renderHook(() => useMapFilesAhead(true));

    vi.advanceTimersByTime(1_999);
    expect(fetched()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(fetched()).toEqual(MAP_FILES);
  });

  it('with the link that Safari knows, where the browser does nothing for a prefetch', () => {
    vi.spyOn(DOMTokenList.prototype, 'supports').mockReturnValue(false);
    renderHook(() => useMapFilesAhead(true));
    idle?.();

    expect(links().map(({ rel }) => rel)).toEqual(MAP_FILES.map(() => 'preload'));
  });

  it('and leaves no link behind, answered or not: Vite would take it for its own', () => {
    renderHook(() => useMapFilesAhead(true));
    idle?.();
    const [first, second] = links();
    first!.dispatchEvent(new Event('load'));
    second!.dispatchEvent(new Event('error'));

    expect(links()).toHaveLength(MAP_FILES.length - 2);
  });
});
