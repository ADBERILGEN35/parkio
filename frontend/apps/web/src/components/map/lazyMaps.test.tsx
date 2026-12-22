import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LazySpotMap } from './lazyMaps';

const maps = vi.hoisted(() => ({ loadFails: false, drawFails: false, cssFails: false, unnamedFails: false }));

/** The addresses asked for after a failed import: Chromium never asks for a failed one again. */
const askedAgain = vi.hoisted(() => [] as string[]);

vi.mock('@/lib/importAgain', async (importOriginal) => {
  const { importAgain } = await importOriginal<typeof import('@/lib/importAgain')>();
  return {
    importAgain: (load: () => Promise<unknown>) =>
      importAgain(
        () => (maps.loadFails ? Promise.reject(chunkError()) : load()),
        (address) => {
          askedAgain.push(address.replace(/\d+$/, 'N'));
          return Promise.reject(chunkError());
        },
      ),
  };
});

const MAP_CSS = 'http://localhost:3000/assets/maplibre-gl-test.css';

/** A failed load: what the browser gives when the map's file or its CSS cannot be fetched. */
function chunkError() {
  return new TypeError('Failed to fetch dynamically imported module: /assets/SpotMap.js');
}

vi.mock('./smallMaps', () => ({
  get SpotMap() {
    if (maps.cssFails) throw new Error(`Unable to preload CSS for ${MAP_CSS}`);
    return ({ ariaLabel }: { ariaLabel?: string }) => {
      if (maps.drawFails) throw new Error('WebGL context lost');
      return <div role="region" aria-label={ariaLabel} />;
    };
  },
  get MapPicker() {
    if (maps.unnamedFails) throw new TypeError('Importing a module script failed.');
    if (maps.cssFails) throw new Error(`Unable to preload CSS for ${MAP_CSS}`);
    return () => <div role="region" aria-label="Picker" />;
  },
}));

afterEach(() => {
  maps.loadFails = false;
  maps.drawFails = false;
  maps.cssFails = false;
  maps.unnamedFails = false;
  askedAgain.length = 0;
  document.head.querySelectorAll('link').forEach((link) => link.remove());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stylesheets() {
  return [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter(
    (link) => link.href === MAP_CSS,
  );
}

/** A map loaded once stays loaded for the tab: a load failure needs a fresh copy of the module. */
async function freshLazyMaps() {
  vi.resetModules();
  return import('./lazyMaps');
}

const pages = resolve(__dirname, '../../pages');

/** E2E-WE-06: these pages could not render any text before MapLibre had loaded. */
describe('small maps load when shown', () => {
  it.each(['SpotDetailPage.tsx', 'MunicipalFacilityLocationSection.tsx', 'UploadPage.tsx'])(
    '%s does not import a MapLibre map statically',
    (file) => {
      const source = readFileSync(resolve(pages, file), 'utf8');
      expect(source).not.toMatch(/from '@\/components\/map\/(SpotMap|MapPicker)'/);
    },
  );

  it('holds the map place while the map loads, then shows the map', async () => {
    render(<LazySpotMap latitude={38.42} longitude={27.14} height={240} ariaLabel="Spot location" />);

    expect(screen.getByTestId('map-placeholder')).toHaveStyle({ height: '240px' });
    expect(await screen.findByRole('region', { name: 'Spot location' })).toBeInTheDocument();
    expect(screen.queryByTestId('map-placeholder')).toBeNull();
  });

  /** D955-02: the failure stays in the map's box, the page around it stays. */
  it.each([
    ['the map file cannot load', 'loadFails'],
    ['the map throws while it draws', 'drawFails'],
  ] as const)('keeps the page and offers a retry when %s', async (_case, flag) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    maps[flag] = true;
    const { LazySpotMap } = await freshLazyMaps();
    render(
      <div>
        <h1>Spot</h1>
        <LazySpotMap latitude={38.42} longitude={27.14} ariaLabel="Spot location" />
      </div>,
    );

    expect(await screen.findByText('The map could not load. The rest of the page still works.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Spot' })).toBeInTheDocument();

    maps[flag] = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    const map = await screen.findByRole('region', { name: 'Spot location' });
    expect(screen.queryByTestId('map-unavailable')).toBeNull();
    // The pressed button is gone: focus stays on the map's box, not on the page's body.
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toContainElement(map);
  });

  it.each(['LazySpotMap', 'LazyMapPicker'] as const)('asks for the file of %s under a new address too', async (name) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    maps.loadFails = true;
    const lazyMaps = await freshLazyMaps();
    if (name === 'LazySpotMap') render(<lazyMaps.LazySpotMap latitude={38.42} longitude={27.14} />);
    else render(<lazyMaps.LazyMapPicker latitude={null} longitude={null} onPick={() => {}} />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Try again' }));

    await screen.findByRole('button', { name: 'Try again' });
    expect(askedAgain).toEqual(['/assets/SpotMap.js?again=N', '/assets/SpotMap.js?again=N']);
  });

  it('tells the share page how to go on without the picker', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    maps.loadFails = true;
    const { LazyMapPicker } = await freshLazyMaps();
    render(<LazyMapPicker latitude={null} longitude={null} onPick={() => {}} />);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'The map could not load. Search for the place above, or enter its coordinates under “Advanced coordinates”.',
    );
    maps.loadFails = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: 'Picker' })).toBeInTheDocument();
  });

  it('says what the place offers instead, and nothing about a photo, where the picker is not in the share form', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    maps.unnamedFails = true;
    const { LazyMapPicker } = await freshLazyMaps();
    render(<LazyMapPicker latitude={null} longitude={null} onPick={() => {}} failedMessage="Search above." />);

    // The reload is offered, so its note would show too.
    expect(await screen.findByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.getByText('Search above.')).toBeInTheDocument();
    expect(screen.getByRole('status')).not.toHaveTextContent(/Advanced coordinates|photo/);
  });
});

/** A stylesheet that failed, and a map file gone after a deploy. */
describe('a map whose files failed', () => {
  it('asks again for a stylesheet that failed, and does not draw the map without it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // What Vite leaves behind: the failed link, which its preload never asks for again.
    const failed = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: MAP_CSS });
    document.head.append(failed);
    maps.cssFails = true;
    const { LazySpotMap } = await freshLazyMaps();
    render(<LazySpotMap latitude={38.42} longitude={27.14} ariaLabel="Spot location" />);
    await screen.findByTestId('map-unavailable');

    // The script would load now, but the stylesheet is asked for again first.
    maps.cssFails = false;
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    let [request] = stylesheets();
    expect(request).not.toBe(failed);
    expect(failed.isConnected).toBe(false);
    expect(screen.getByTestId('map-placeholder')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Spot location' })).toBeNull();

    // It fails again: still no map without its stylesheet.
    fireEvent.error(request);
    await screen.findByTestId('map-unavailable');
    expect(screen.queryByRole('region', { name: 'Spot location' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    [request] = stylesheets();
    expect(stylesheets()).toHaveLength(1);
    fireEvent.load(request);
    expect(await screen.findByRole('region', { name: 'Spot location' })).toBeInTheDocument();
  });

  it.each([
    ['LazySpotMap', 'The map could not load. The rest of the page still works.'],
    [
      'LazyMapPicker',
      'The map could not load. Search for the place above, or enter its coordinates under “Advanced coordinates”. Reloading the page may bring it back, but loses the photo and details entered here.',
    ],
  ] as const)('%s offers the page reload, never doing it itself, when its file is gone', async (name, text) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const checks: string[] = [];
    let answer: (response: Response) => void = () => {};
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      checks.push(`${init?.method} ${String(input)}`);
      return new Promise((resolve) => (answer = resolve));
    });
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    maps.loadFails = true;
    const lazyMaps = await freshLazyMaps();
    if (name === 'LazySpotMap') render(<lazyMaps.LazySpotMap latitude={38.42} longitude={27.14} />);
    else render(<lazyMaps.LazyMapPicker latitude={null} longitude={null} onPick={() => {}} />);

    // The control in the box's place before the check answers keeps its action after it answers.
    const retry = await screen.findByRole('button', { name: 'Try again' });
    await vi.waitFor(() => expect(checks).toEqual(['HEAD /assets/SpotMap.js']));
    answer(new Response(null, { status: 404 }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getAllByRole('button')[0]).toBe(retry);
    expect(retry).toHaveAccessibleName('Try again');
    expect(reload).not.toHaveBeenCalled();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
    await user.click(retry);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('offers the reload next to the retry when the browser names no file (WebKit)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const check = vi.spyOn(globalThis, 'fetch');
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    maps.unnamedFails = true;
    const { LazyMapPicker } = await freshLazyMaps();
    render(<LazyMapPicker latitude={null} longitude={null} onPick={() => {}} />);

    expect(await screen.findByText(/but loses the photo and details entered here.$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(check).not.toHaveBeenCalled();
  });
});
