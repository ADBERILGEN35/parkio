import {
  Map as MapLibreMap,
  type RequestTransformFunction,
  type ResourceType,
  type StyleSpecification,
  type StyleSwapOptions,
} from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isChunkLoadError } from '@/lib/chunkReload';
import {
  MapUnsupportedError,
  assertMapSupported,
  canDrawWebgl2,
  canStartMapWorker,
  mapUnsupportedReason,
} from './maplibreSetup';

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

/** A browser that gives no WebGL 2 context, as with WebGL turned off or a GPU it refuses. */
function stubNoWebgl2() {
  const getContext = HTMLCanvasElement.prototype.getContext;
  return vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    ...args: unknown[]
  ) {
    return args[0] === 'webgl2' ? null : (Reflect.apply(getContext, this, args) as RenderingContext | null);
  } as typeof getContext);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
    expect(() => assertMapSupported()).not.toThrow();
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
    expect(() => fresh.assertMapSupported()).toThrow(fresh.MapUnsupportedError);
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
      assertMapSupported();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MapUnsupportedError);
    expect(thrown).toHaveProperty('name', 'MapUnsupportedError');
    expect(thrown).toHaveProperty('reason', 'module-worker');
    expect(String(thrown)).toContain("This browser cannot start the map's worker, a module worker");
    expect(isChunkLoadError(thrown)).toBe(false);
  });
});

describe('whether the browser gives the map a WebGL 2 context (D-F3a)', () => {
  it('says yes where it does, and releases the context it asked for at once', () => {
    const loseContext = vi.fn();
    const getExtension = vi.fn((name: string) => (name === 'WEBGL_lose_context' ? { loseContext } : null));
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ getExtension } as unknown as WebGL2RenderingContext);

    expect(canDrawWebgl2()).toBe(true);
    expect(getContext).toHaveBeenCalledOnce();
    expect(getContext).toHaveBeenCalledWith('webgl2');
    expect(loseContext).toHaveBeenCalledOnce();
    expect(mapUnsupportedReason()).toBeNull();
    expect(() => assertMapSupported()).not.toThrow();
  });

  it('says no where the browser gives no WebGL 2 context, and so does the check of the maps', () => {
    stubNoWebgl2();

    expect(canDrawWebgl2()).toBe(false);
    expect(mapUnsupportedReason()).toBe('webgl2');
  });

  it('says no where asking for the context throws', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      throw new Error('context lost');
    });

    expect(canDrawWebgl2()).toBe(false);
  });

  it('asks once per page', () => {
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ getExtension: () => null } as unknown as WebGL2RenderingContext);

    canDrawWebgl2();
    canDrawWebgl2();
    expect(canDrawWebgl2()).toBe(true);
    expect(getContext).toHaveBeenCalledOnce();
  });

  it('is not asked where the worker cannot start: that answer costs nothing, a context does', () => {
    stubBrowser(TypeNotRead);
    const getContext = stubNoWebgl2();

    expect(mapUnsupportedReason()).toBe('module-worker');
    expect(getContext).not.toHaveBeenCalled();
  });

  it('gives the small maps a named error that is not taken for a missing file', () => {
    stubNoWebgl2();

    let thrown: unknown;
    try {
      assertMapSupported();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MapUnsupportedError);
    expect(thrown).toHaveProperty('name', 'MapUnsupportedError');
    expect(thrown).toHaveProperty('reason', 'webgl2');
    expect(String(thrown)).toContain('This browser gives the map no WebGL 2 context');
    expect(isChunkLoadError(thrown)).toBe(false);
  });
});

describe('the fonts of the labels, and the icons beside them (PF-1, PF-7)', () => {
  const STYLE_ADDRESS = 'https://api.maptiler.com/maps/streets-v2/style.json?key=test';
  const PROVIDED: StyleSpecification = {
    version: 8,
    name: 'Streets',
    sources: { streets: { type: 'vector', url: 'https://api.maptiler.com/tiles/v3/tiles.json', attribution: '© MapTiler' } },
    sprite: 'https://api.maptiler.com/maps/streets-v2/sprite',
    glyphs: 'https://api.maptiler.com/fonts/{fontstack}/{range}.pbf',
    layers: [
      { id: 'road', type: 'line', source: 'streets', 'source-layer': 'road', layout: { 'line-cap': 'round' } },
      { id: 'road-name', type: 'symbol', source: 'streets', 'source-layer': 'road', layout: { 'text-font': ['Roboto Medium'] } },
      { id: 'city', type: 'symbol', source: 'streets', 'source-layer': 'place', layout: { 'text-letter-spacing': 0.1 } },
      {
        id: 'district',
        type: 'symbol',
        source: 'streets',
        'source-layer': 'place',
        layout: { 'text-letter-spacing': ['match', ['get', 'class'], 'suburb', 0.2, 0] },
      },
    ],
  };

  /** A browser that hands back `pixel` for everything drawn on a canvas; without one it has no canvas. */
  function stubCanvas(pixel?: readonly number[]) {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      (pixel && {
        fillRect: () => undefined,
        getImageData: (_x: number, _y: number, width: number, height: number) => ({
          data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, index) => pixel[index % 4]!),
        }),
      }) as unknown as CanvasRenderingContext2D,
    );
  }
  const AS_DRAWN = [0, 80, 203, 255];

  function stubConnection(connection: { saveData: boolean; effectiveType?: string } | undefined) {
    vi.stubGlobal('navigator', Object.create(navigator, { connection: { value: connection } }));
  }

  /** Gives a map its style as every map of the app gets it, and returns what MapLibre then works with. */
  function giveStyle(style: string | StyleSpecification | null) {
    const map = { _updateStyle: vi.fn(), setTransformRequest: vi.fn() };
    MapLibreMap.prototype.setStyle.call(map as unknown as MapLibreMap, style, {
      localIdeographFontFamily: 'sans-serif',
    });
    const [asked, options] = map._updateStyle.mock.calls[0] as [typeof style, StyleSwapOptions];
    return { asked, options, setTransformRequest: map.setTransformRequest };
  }

  it("are the device's own: the provider's style loses its fonts", () => {
    stubCanvas(AS_DRAWN);
    const { asked, options } = giveStyle(STYLE_ADDRESS);

    // MapLibre still asks for the style itself, so a refused style and the retry stay as they were.
    expect(asked).toBe(STYLE_ADDRESS);
    expect(options).toMatchObject({ localIdeographFontFamily: 'sans-serif' });
    const drawn = options.transformStyle!(undefined, PROVIDED);
    expect(drawn).not.toHaveProperty('glyphs');
    expect(PROVIDED).toHaveProperty('glyphs');
    expect({ ...drawn, glyphs: PROVIDED.glyphs, layers: PROVIDED.layers }).toEqual(PROVIDED);
  });

  it("stand as close as the provider's, whose widths are cut, or a street that its name just fits would lose it", () => {
    stubCanvas(AS_DRAWN);
    const [road, roadName, city, district] = PROVIDED.layers;
    const { layers } = giveStyle(STYLE_ADDRESS).options.transformStyle!(undefined, PROVIDED);

    expect(layers).toEqual([
      road,
      { ...roadName, layout: { 'text-font': ['Roboto Medium'], 'text-letter-spacing': -0.03 } },
      { ...city, layout: { 'text-letter-spacing': expect.closeTo(0.07) } },
      // MapLibre refuses some expressions inside another one, so the provider's own stay as they are.
      district,
    ]);
  });

  it('come no closer when the browser gives a lost drawing surface back: MapLibre then gives the map its own style again', () => {
    stubCanvas(AS_DRAWN);
    const drawn = giveStyle(STYLE_ADDRESS).options.transformStyle!(undefined, PROVIDED);
    const { asked, options } = giveStyle(drawn);

    expect(asked).toBe(drawn);
    expect(options.transformStyle!(undefined, drawn)).toEqual(drawn);
  });

  it('also when the browser changes the last bits of what it hands back, which no letter shows', () => {
    stubCanvas([2, 79, 200, 255]);

    expect(giveStyle(STYLE_ADDRESS).options.transformStyle).toBeDefined();
  });

  it.each([
    ['hands back noise for what was drawn, as Tor does', [171, 12, 90, 255]],
    ['hands back a white picture', [255, 255, 255, 255]],
    ['has no canvas to draw letters on', undefined],
  ])("are the provider's in a browser that %s", (_browser, pixel) => {
    stubCanvas(pixel);
    const { asked, options } = giveStyle(STYLE_ADDRESS);

    expect(asked).toBe(STYLE_ADDRESS);
    expect(options.transformStyle).toBeUndefined();
  });

  it('do not hold back a map that is being removed: MapLibre would wait for the style that still loads', () => {
    stubCanvas(AS_DRAWN);
    const { asked, options } = giveStyle(null);

    expect(asked).toBeNull();
    expect(options.transformStyle).toBeUndefined();
  });

  // PF-7: sharp icons stay the rule.
  it.each([
    ['nothing, as Safari and Firefox do', undefined],
    ['a 4G connection', { saveData: false, effectiveType: '4g' }],
    ['no speed', { saveData: false }],
  ])('come with the sharp icon sheet when the browser reports %s', (_report, connection) => {
    stubCanvas(AS_DRAWN);
    stubConnection(connection);

    expect(giveStyle(STYLE_ADDRESS).setTransformRequest).not.toHaveBeenCalled();
  });

  it.each([
    ['data saving', { saveData: true, effectiveType: '4g' }],
    ['a 3G connection', { saveData: false, effectiveType: '3g' }],
    ['a 2G connection', { saveData: false, effectiveType: '2g' }],
    ['a slow 2G connection', { saveData: false, effectiveType: 'slow-2g' }],
  ])('come with the icon sheet of a third of the size when the browser reports %s', (_report, connection) => {
    stubCanvas(AS_DRAWN);
    stubConnection(connection);
    const { setTransformRequest } = giveStyle(STYLE_ADDRESS);
    const request = setTransformRequest.mock.calls[0]![0] as RequestTransformFunction;
    const sheet = 'https://api.maptiler.com/maps/streets-v2/sprite';

    expect(request(`${sheet}@2x.png?key=test`, 'SpriteImage' as ResourceType)).toEqual({ url: `${sheet}.png?key=test` });
    expect(request(`${sheet}@2x.json?key=test`, 'SpriteJSON' as ResourceType)).toEqual({ url: `${sheet}.json?key=test` });
    // A screen of single size asks for the small sheet anyway.
    expect(request(`${sheet}.png?key=test`, 'SpriteImage' as ResourceType)).toEqual({ url: `${sheet}.png?key=test` });
    expect(request('https://api.maptiler.com/tiles/v3/12/2356/1577.pbf?key=test', 'Tile' as ResourceType)).toBeUndefined();
  });
});
