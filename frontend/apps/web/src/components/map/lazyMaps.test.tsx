import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LazySpotMap } from './lazyMaps';

const maps = vi.hoisted(() => ({ loadFails: false, drawFails: false }));

/** A failed load: what the browser gives when the map's file or its CSS cannot be fetched. */
function chunkError() {
  return new TypeError('Failed to fetch dynamically imported module: /assets/SpotMap.js');
}

vi.mock('./SpotMap', () => ({
  get SpotMap() {
    if (maps.loadFails) throw chunkError();
    return ({ ariaLabel }: { ariaLabel?: string }) => {
      if (maps.drawFails) throw new Error('WebGL context lost');
      return <div role="region" aria-label={ariaLabel} />;
    };
  },
}));

vi.mock('./MapPicker', () => ({
  get MapPicker() {
    if (maps.loadFails) throw chunkError();
    return () => <div role="region" aria-label="Picker" />;
  },
}));

afterEach(() => {
  maps.loadFails = false;
  maps.drawFails = false;
});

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
});
