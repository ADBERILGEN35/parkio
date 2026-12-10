import { expect, test, type Page } from '@playwright/test';
import { installMockApi, waitForApp } from './support';

/**
 * CX-F11 map worker scenarios. MapLibre prepares every tile in a worker, and a vector tile is
 * fetched by that worker, never by the page. In the built image the worker is a file of its own
 * that imports the code it shares with the map library (vite-plugins/mapWorker.ts); on the dev
 * server Vite serves MapLibre's own worker file. A worker that does not start leaves an empty map
 * and reports nothing, and the other scenarios would not notice: their map styles have no tiles.
 *
 * Here the style has one vector source, which the scenario answers. Requests for its tiles prove
 * that the page reached the worker and that the worker runs. The tile notice after refused tiles
 * proves that the worker's answers reach the page.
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
async function serveProbeMap(page: Page, status: 200 | 403) {
  const tiles = { answered: 0 };
  await page.route(/^https:\/\/api\.maptiler\.com\/maps\/[^/]+\/style\.json/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PROBE_STYLE) }),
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

test("the map's worker fetches the tiles of a vector source and reports no tile error", async ({ page }) => {
  await installMockApi(page, 'en');
  const tiles = await serveProbeMap(page, 200);
  await page.goto('/explore');
  await waitForApp(page);

  // Only the worker asks for vector tiles; a worker that did not start asks for none.
  await expect.poll(() => tiles.answered, { timeout: 90_000 }).toBeGreaterThanOrEqual(3);
  expect(mapWorkers(page)).not.toHaveLength(0);
  // Three tiles that failed in the worker would raise the tile notice. A worker that takes the
  // tiles and never answers is not told apart here: nothing in the page says that a tile was drawn.
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('map-tile-degraded-notice')).toHaveCount(0);
  await expect(page.getByTestId('public-explore-map-unavailable')).toHaveCount(0);
});

test("the worker's tile failures reach the page as the tile notice", async ({ page }) => {
  await installMockApi(page, 'en');
  const tiles = await serveProbeMap(page, 403);
  await page.goto('/explore');
  await waitForApp(page);

  await expect(page.getByTestId('map-tile-degraded-notice')).toBeVisible({ timeout: 90_000 });
  expect(tiles.answered).toBeGreaterThanOrEqual(3);
  expect(mapWorkers(page)).not.toHaveLength(0);
});
