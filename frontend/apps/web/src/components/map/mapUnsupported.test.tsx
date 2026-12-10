import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import { LazyMapPicker, LazySpotMap } from './lazyMaps';
import type { MapUnsupportedReason } from './maplibreSetup';
import { NearbySpotsMap } from './NearbySpotsMap';

const trackProductEvent = vi.hoisted(() => vi.fn());

// MapLibre/WebGL cannot run in jsdom: here a map is a plain element.
vi.mock('react-map-gl/maplibre', () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <div data-testid="map">{children}</div>,
  Marker: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  useMap: () => ({ current: null }),
}));

vi.mock('@/services/productAnalytics', () => ({ trackProductEvent }));

/** As a browser does for an address it cannot parse (the check asks with one). */
function refuseAddress(url: string | URL) {
  try {
    new URL(String(url));
  } catch {
    throw new DOMException(`The URL '${String(url)}' is invalid.`, 'SyntaxError');
  }
}

/**
 * D-F3a: the map's worker is a module worker. A browser before Firefox 114 either does not read the
 * worker's type and runs the file as a classic script, or refuses a module worker. Either way the map
 * would stay empty without a word; each map shows its "could not load" state instead.
 */
const withoutModuleWorkers = {
  "does not read the worker's type": class {
    constructor(url: string | URL, options?: WorkerOptions) {
      void options?.name;
      refuseAddress(url);
    }
    terminate() {}
  },
  'refuses a module worker': class {
    constructor(url: string | URL, options?: WorkerOptions) {
      if (options?.type === 'module') throw new TypeError('Module scripts are not supported on DedicatedWorker yet.');
      refuseAddress(url);
    }
    terminate() {}
  },
};

/**
 * D-F3a: MapLibre 6 draws with WebGL 2 only. A browser that gives no WebGL 2 context (WebGL turned
 * off, or a GPU it refuses) gets a map that reports the failure before anything listens, and stays
 * empty without a word. Each map shows its "could not load" state there too.
 */
function withoutWebgl2() {
  const getContext = HTMLCanvasElement.prototype.getContext;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    ...args: unknown[]
  ) {
    return args[0] === 'webgl2' ? null : (Reflect.apply(getContext, this, args) as RenderingContext | null);
  } as typeof getContext);
}

/** Each browser that cannot show the map, as a stub of its own, and the reason the map gives. */
const unsupportedBrowsers: Record<string, { stub: () => void; reason: MapUnsupportedReason }> = {
  ...Object.fromEntries(
    Object.entries(withoutModuleWorkers).map(([behaviour, OldWorker]) => [
      behaviour,
      { stub: () => vi.stubGlobal('Worker', OldWorker), reason: 'module-worker' as const },
    ]),
  ),
  'gives no WebGL 2 context': { stub: withoutWebgl2, reason: 'webgl2' },
};

function nearbyMap(onStyleUnavailable: () => void, onLocate: () => void = () => {}) {
  return (
    <NearbySpotsMap
      center={{ lat: 41, lng: 29 }}
      spots={[]}
      onPickCenter={() => undefined}
      ariaLabel="Interactive parking discovery map"
      onStyleUnavailable={onStyleUnavailable}
      showFloatingControls
      onLocate={onLocate}
    />
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  trackProductEvent.mockClear();
});

describe.each(Object.entries(unsupportedBrowsers))('a browser that %s', (_behaviour, { stub: stubBrowser, reason }) => {
  it("gets the map pages' notice that the map could not load, once, and no MapLibre map", () => {
    stubBrowser();
    const onStyleUnavailable = vi.fn();
    // Strict mode runs the effects twice, as the dev app does: the page is still told once.
    renderWithProviders(nearbyMap(onStyleUnavailable), { strict: true });

    expect(onStyleUnavailable).toHaveBeenCalledOnce();
    expect(trackProductEvent).toHaveBeenCalledOnce();
    expect(trackProductEvent).toHaveBeenCalledWith('map_init_failed', { mapErrorCode: 'load_failed' });
    expect(screen.queryByTestId('map')).toBeNull();
    expect(screen.getByTestId('nearby-map-unsupported')).toHaveAttribute('data-reason', reason);
  });

  it('keeps the locate button, without zoom, since it moves the lists to the user', async () => {
    stubBrowser();
    const onLocate = vi.fn();
    renderWithProviders(nearbyMap(() => {}, onLocate));

    await userEvent.setup().click(screen.getByTestId('map-floating-locate'));
    expect(onLocate).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('map-floating-zoom-in')).toBeNull();
    expect(screen.queryByTestId('map-floating-zoom-out')).toBeNull();
  });

  it("gets the small map's box with its retry, which shows the box again", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubBrowser();
    render(<LazySpotMap latitude={38.42} longitude={27.14} ariaLabel="Spot location" />);

    expect(await screen.findByText('The map could not load. The rest of the page still works.')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('The map could not load. The rest of the page still works.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByTestId('map')).toBeNull();
  });

  it("gets the picker's box, which says how to go on without the map", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubBrowser();
    render(<LazyMapPicker latitude={null} longitude={null} onPick={() => {}} />);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'The map could not load. Search for the place above, or enter its coordinates under “Advanced coordinates”.',
    );
    expect(screen.queryByTestId('map')).toBeNull();
  });
});

describe('a browser with module workers and WebGL 2', () => {
  it('gets every map, and no notice', async () => {
    const onStyleUnavailable = vi.fn();
    renderWithProviders(nearbyMap(onStyleUnavailable));
    render(<LazySpotMap latitude={38.42} longitude={27.14} ariaLabel="Spot location" />);
    render(<LazyMapPicker latitude={null} longitude={null} onPick={() => {}} />);

    expect(await screen.findAllByTestId('map')).toHaveLength(3);
    expect(onStyleUnavailable).not.toHaveBeenCalled();
    expect(trackProductEvent).not.toHaveBeenCalled();
    expect(screen.queryByTestId('nearby-map-unsupported')).toBeNull();
    expect(screen.queryByTestId('map-unavailable')).toBeNull();
    // The full rail, inside the map.
    expect(screen.getByTestId('map-floating-zoom-in')).toBeInTheDocument();
  });
});
