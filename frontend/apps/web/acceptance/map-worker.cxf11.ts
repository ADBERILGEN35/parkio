import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { EXPLORE_FACILITY, SPOT_ID, installMockApi, member, snap, spaGoto, waitForApp } from './support';

/**
 * CX-F11 map worker scenarios. MapLibre prepares every tile in a worker, and a vector tile is
 * fetched by that worker, never by the page. In the built image the worker is a file of its own
 * that imports the code it shares with the map library (vite-plugins/mapWorker.ts); on the dev
 * server Vite serves MapLibre's own worker file. A worker that does not start leaves an empty map
 * and reports nothing, and the other scenarios would not notice: their map styles have no tiles.
 *
 * Here the style has one vector source, which the scenario answers. Requests for its tiles prove
 * that the page reached the worker and that the worker runs. The tile notice after refused tiles
 * proves that the worker's answers reach the page, and the probe's colour on the canvas that the
 * page drew them.
 *
 * The built app runs these scenarios in Chromium, Firefox and WebKit too (D-F3a,
 * playwright.map-engines.config.ts). MapLibre 6 draws with WebGL 2 only, and every engine must give
 * it, with one exception that `mapExpected` names.
 */
const PROBE_TILES = 'https://api.maptiler.com/tiles/cxf11-probe/{z}/{x}/{y}.pbf';
const PROBE_TILE_URL = /^https:\/\/api\.maptiler\.com\/tiles\/cxf11-probe\/\d+\/\d+\/\d+\.pbf/;

const PROBE_STYLE = {
  version: 8,
  sources: { probe: { type: 'vector', tiles: [PROBE_TILES], minzoom: 0, maxzoom: 14 } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#eef1f5' } },
    { id: 'probe-fill', type: 'fill', source: 'probe', 'source-layer': 'probe', paint: { 'fill-color': '#c8d6e5' } },
  ],
};

/** A vector tile (Mapbox Vector Tile 2) with one layer, `probe`, and in it one square that covers the tile. */
function probeTile(): Buffer {
  const varint = (value: number) => {
    const bytes: number[] = [];
    do {
      bytes.push((value & 0x7f) | (value > 0x7f ? 0x80 : 0));
      value >>>= 7;
    } while (value > 0);
    return bytes;
  };
  const zigzag = (value: number) => (value << 1) ^ (value >> 31);
  const number = (field: number, value: number) => [...varint((field << 3) | 0), ...varint(value)];
  const bytes = (field: number, payload: number[]) => [...varint((field << 3) | 2), ...varint(payload.length), ...payload];
  // MoveTo the corner, LineTo right, down and left, ClosePath: commands with zigzag-encoded steps.
  const square = [9, zigzag(0), zigzag(0), 26, zigzag(4096), zigzag(0), zigzag(0), zigzag(4096), zigzag(-4096), zigzag(0), 15];
  // Feature: type 3 (polygon) and its geometry. Layer: version 2, name, the feature, extent 4096.
  const feature = [...number(3, 3), ...bytes(4, square.flatMap(varint))];
  const layer = [...number(15, 2), ...bytes(1, [...Buffer.from('probe')]), ...bytes(2, feature), ...number(5, 4096)];
  return Buffer.from(bytes(3, layer));
}

/** Serves the probe style and answers its tiles with `status`; counts the tile requests answered. */
async function serveProbeMap(page: Page, status: 200 | 403, style: object = PROBE_STYLE) {
  const tiles = { answered: 0 };
  await page.route(/^https:\/\/api\.maptiler\.com\/maps\/[^/]+\/style\.json/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(style) }),
  );
  await page.route(PROBE_TILE_URL, async (route) => {
    await route.fulfill(
      status === 200
        ? { status, contentType: 'application/x-protobuf', body: probeTile() }
        : { status, contentType: 'text/plain', body: 'refused' },
    );
    tiles.answered += 1;
  });
  return tiles;
}

/** The addresses of the page's MapLibre workers. */
function mapWorkers(page: Page) {
  return page
    .workers()
    .map((worker) => worker.url())
    .filter((url) => /maplibre-gl-worker/.test(url));
}

/** The page's WebGL 2 as the map would get it: its version and renderer, or `none`. */
function webgl2Of(page: Page): Promise<string> {
  return page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return 'none';
    const said = `${gl.getParameter(gl.VERSION)} (${gl.getParameter(gl.RENDERER)})`;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return said;
  });
}

/**
 * What Explore shows where the browser cannot show the map (D-F3a): the notice, the list and locate.
 * The map's place says why (`module-worker` or `webgl2`): the worker is asked first, so `webgl2`
 * also says that the browser's module worker check answered yes.
 */
async function expectExploreWithoutMap(page: Page, tiles: { answered: number }, reason: 'module-worker' | 'webgl2') {
  await expect(page.getByTestId('public-explore-map-unavailable')).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('nearby-map-unsupported')).toHaveAttribute('data-reason', reason);
  await expect(page.getByText(EXPLORE_FACILITY.displayName).first()).toBeVisible();
  // Locate still moves the list to the visitor; zooming a map that is not there is not offered.
  await expect(page.getByTestId('map-floating-locate')).toBeVisible();
  await expect(page.getByTestId('map-floating-zoom-in')).toHaveCount(0);
  await expect(page.locator('canvas.maplibregl-canvas')).toHaveCount(0);
  expect(tiles.answered).toBe(0);
}

/**
 * Whether the page on Explore is to show a map. Every engine must give the map WebGL 2, with one
 * exception: Firefox in the engine run (project `map-firefox`) on a GitHub runner, which has no GPU,
 * may have none (playwright.map-engines.config.ts). There the page must show what such a browser
 * gets, the "could not load" notice with its list, checked as strictly, and that its module worker
 * check answered yes. The run then says that Firefox's drawing is not proven, and neither are its
 * worker and tiles, since no map starts them. Anywhere else, a missing WebGL 2 fails the test.
 */
async function mapExpected(page: Page, testInfo: TestInfo, tiles: { answered: number }): Promise<boolean> {
  const webgl2 = await webgl2Of(page);
  testInfo.annotations.push({ type: 'webgl2', description: webgl2 });
  if (webgl2 !== 'none') return true;
  expect(testInfo.project.name, 'no WebGL 2: only Firefox in the engine run may have none').toBe('map-firefox');
  testInfo.annotations.push({ type: 'Firefox drawing', description: 'not proven on CI (no WebGL 2 on the runner)' });
  testInfo.annotations.push({
    type: 'Firefox worker and tiles',
    description: 'not proven on CI (no map without WebGL 2); its module worker check said yes',
  });
  await expectExploreWithoutMap(page, tiles, 'webgl2');
  return false;
}

test("the map's worker fetches the tiles of a vector source and reports no tile error", async ({ page }, testInfo) => {
  await installMockApi(page, 'en');
  const tiles = await serveProbeMap(page, 200);
  await page.goto('/explore');
  await waitForApp(page);
  if (!(await mapExpected(page, testInfo, tiles))) return;

  // Only the worker asks for vector tiles; a worker that did not start asks for none.
  await expect.poll(() => tiles.answered, { timeout: 90_000 }).toBeGreaterThanOrEqual(3);
  expect(mapWorkers(page)).not.toHaveLength(0);
  // Three tiles that failed in the worker would raise the tile notice. A worker that takes the
  // tiles and never answers is not told apart here; the next scenario reads the canvas for that.
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('map-tile-degraded-notice')).toHaveCount(0);
  await expect(page.getByTestId('public-explore-map-unavailable')).toHaveCount(0);
});

test("the worker's tile failures reach the page as the tile notice", async ({ page }, testInfo) => {
  await installMockApi(page, 'en');
  const tiles = await serveProbeMap(page, 403);
  await page.goto('/explore');
  await waitForApp(page);
  if (!(await mapExpected(page, testInfo, tiles))) return;

  await expect(page.getByTestId('map-tile-degraded-notice')).toBeVisible({ timeout: 90_000 });
  expect(tiles.answered).toBeGreaterThanOrEqual(3);
  expect(mapWorkers(page)).not.toHaveLength(0);
});

/** The probe layer's fill, `#c8d6e5`. The style's background, `#eef1f5`, is what an undrawn tile shows. */
const PROBE_FILL = [0xc8, 0xd6, 0xe5] as const;

/**
 * The share of the map canvas that shows a colour, by default the probe's fill, from a screenshot of
 * the canvas: what the page shows, controls and panels over the map included. The screenshot is read
 * in the page, which every browser can decode.
 */
async function colourShare(page: Page, colour: readonly number[] = PROBE_FILL): Promise<number> {
  const png = await page.locator('canvas.maplibregl-canvas').first().screenshot();
  return page.evaluate(
    async ({ base64, fill }) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const board = document.createElement('canvas');
      board.width = image.width;
      board.height = image.height;
      const context = board.getContext('2d');
      if (!context) return 0;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, board.width, board.height);
      let filled = 0;
      for (let index = 0; index < data.length; index += 4) {
        const near = [0, 1, 2].every((channel) => Math.abs(data[index + channel] - fill[channel]) <= 8);
        if (near) filled += 1;
      }
      return filled / (data.length / 4);
    },
    { base64: png.toString('base64'), fill: [...colour] },
  );
}

test('the map draws the vector tiles that its worker prepared', async ({ page, browser }, testInfo) => {
  testInfo.annotations.push({ type: 'browser', description: `${browser.browserType().name()} ${browser.version()}` });
  await installMockApi(page, 'en');
  const tiles = await serveProbeMap(page, 200);
  await page.goto('/explore');
  await waitForApp(page);
  if (!(await mapExpected(page, testInfo, tiles))) {
    await snap(page, testInfo, `without-webgl2-${testInfo.project.name}`);
    return;
  }

  await expect.poll(() => tiles.answered, { timeout: 90_000 }).toBeGreaterThanOrEqual(3);
  // Every probe tile is one square of the fill: drawn tiles cover the map with it.
  await expect.poll(() => colourShare(page), { timeout: 30_000 }).toBeGreaterThan(0.3);
  testInfo.annotations.push({ type: 'probe fill share', description: (await colourShare(page)).toFixed(3) });
  // One file per engine: the engine run writes all three into the same folder.
  await snap(page, testInfo, `drawn-${testInfo.project.name}`);
});

/** The colour of the probe's labels, `#b00020`. */
const LABEL_COLOUR = [0xb0, 0x00, 0x20] as const;

/** The probe style as the provider writes one: it names label fonts, and a label stands in the middle of every tile. */
const LABELLED_STYLE = {
  ...PROBE_STYLE,
  glyphs: 'https://api.maptiler.com/fonts/{fontstack}/{range}.pbf',
  layers: [
    ...PROBE_STYLE.layers,
    {
      id: 'probe-label',
      type: 'symbol',
      source: 'probe',
      'source-layer': 'probe',
      layout: {
        'text-field': 'Iğdır, Üçyol, Şöförler, İÜŞÇÖĞ',
        'text-font': ['Roboto Medium', 'Noto Sans Regular'],
        'text-size': 28,
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: { 'text-color': '#b00020' },
    },
  ],
};

/**
 * PF-1: the provider sends its label fonts without a cache header, so every map downloaded them again,
 * and drew no street until they were there. The app takes them out of the style, and the letters are
 * drawn with the device's fonts. The picture shows the Turkish ones.
 */
test("the map draws its labels with the device's fonts and asks for none", async ({ page }, testInfo) => {
  await installMockApi(page, 'en');
  const fonts: string[] = [];
  page.on('request', (request) => {
    if (/^https:\/\/api\.maptiler\.com\/fonts\//.test(request.url())) fonts.push(new URL(request.url()).pathname);
  });
  const tiles = await serveProbeMap(page, 200, LABELLED_STYLE);
  await page.goto('/explore');
  await waitForApp(page);
  if (!(await mapExpected(page, testInfo, tiles))) return;

  await expect.poll(() => colourShare(page, LABEL_COLOUR), { timeout: 90_000 }).toBeGreaterThan(0.001);
  testInfo.annotations.push({ type: 'label share', description: (await colourShare(page, LABEL_COLOUR)).toFixed(4) });
  await snap(page, testInfo, `labels-${testInfo.project.name}`);
  expect(fonts).toEqual([]);
});

/**
 * D-F3a: a browser that cannot start a module worker, as Firefox before 114: it either does not read
 * the worker's type and runs the file as a classic script, which stops at its first `import`, or it
 * refuses a module worker. MapLibre listens for neither, so without the app's check the map would
 * stay empty without a word. The page stands in for such a browser by replacing `Worker` first.
 */
const WITHOUT_MODULE_WORKERS = {
  "does not read the worker's type": () => {
    const Native = window.Worker;
    window.Worker = function Worker(url: string | URL, options?: WorkerOptions) {
      return new Native(url, { name: options?.name });
    } as unknown as typeof Worker;
  },
  'refuses a module worker': () => {
    const Native = window.Worker;
    window.Worker = function Worker(url: string | URL, options?: WorkerOptions) {
      if (options?.type === 'module') throw new TypeError('Module scripts are not supported on DedicatedWorker yet.');
      return new Native(url, options);
    } as unknown as typeof Worker;
  },
};

/**
 * D-F3a: a browser that gives no WebGL 2 context, as one with WebGL turned off or a GPU that the
 * browser refuses. MapLibre 6 reports that from inside its constructor, before anything listens, so
 * without the app's check the map would stay empty without a word. The page stands in for such a
 * browser by answering `webgl2` contexts with none.
 */
function withoutWebgl2() {
  const native = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function getContext(this: HTMLCanvasElement, ...args: unknown[]) {
    return args[0] === 'webgl2' ? null : Reflect.apply(native, this, args);
  } as typeof native;
}

const UNSUPPORTED_BROWSERS = [
  ...Object.entries(WITHOUT_MODULE_WORKERS).map(([behaviour, unsupported]) => ({
    behaviour,
    unsupported,
    reason: 'module-worker' as const,
  })),
  { behaviour: 'gives no WebGL 2 context', unsupported: withoutWebgl2, reason: 'webgl2' as const },
];

for (const { behaviour, unsupported, reason } of UNSUPPORTED_BROWSERS) {
  test(`a browser that ${behaviour} is told on /explore that the map could not load, and keeps the list`, async ({
    page,
  }) => {
    await page.addInitScript(unsupported);
    await installMockApi(page, 'en');
    const tiles = await serveProbeMap(page, 200);
    await page.goto('/explore');
    await waitForApp(page);

    await expectExploreWithoutMap(page, tiles, reason);
  });
}

for (const [without, unsupported] of [
  ['module workers', WITHOUT_MODULE_WORKERS['refuses a module worker']],
  ['WebGL 2', withoutWebgl2],
] as const) {
  test(`a browser without ${without} is told on /map and on a spot page that the map could not load`, async ({
    page,
  }) => {
    await page.addInitScript(unsupported);
    await installMockApi(page, 'en', { signedIn: member });
    const tiles = await serveProbeMap(page, 200);
    await page.goto('/map');
    await waitForApp(page);
    await expect(page.getByTestId('map-page-map-unavailable').first()).toBeVisible({ timeout: 90_000 });

    // A small map says it in its own box, with a retry that asks again. (No page reload is offered: the
    // error is not a missing file, which maplibreSetup.test.ts pins.)
    await spaGoto(page, `/spots/${SPOT_ID}`);
    const box = page.getByTestId('map-unavailable');
    await expect(box).toContainText('The map could not load. The rest of the page still works.', { timeout: 30_000 });
    await box.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('map-unavailable')).toContainText('The map could not load.');
    await expect(page.locator('canvas.maplibregl-canvas')).toHaveCount(0);
    expect(tiles.answered).toBe(0);
  });
}
