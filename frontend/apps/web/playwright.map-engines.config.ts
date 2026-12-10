import { defineConfig, devices } from '@playwright/test';

/**
 * D-F3a: the built map in Firefox and WebKit, with Chromium as the control
 * (`.github/workflows/web-map-engines.yml`). The map's worker is a module worker that imports the
 * code it shares with the map library (vite-plugins/mapWorker.ts, #961); the dev server serves
 * MapLibre's own files instead, so these runs serve a production build with `vite preview`.
 *
 * The scenarios are `acceptance/map-worker.cxf11.ts`: tiles that only the worker asks for, the tile
 * notice for refused tiles, the colour of the fixture layer that the worker prepared on the canvas,
 * and the "could not load" states of a browser without module workers or without WebGL 2. Every API call and every
 * fixture tile is answered with page.route, and requests to other hosts are refused. Service workers
 * are blocked: a request that the app's service worker answered would not reach the routes.
 *
 * Build first, with the API base `http://localhost:4183/api/v1` and a synthetic map key:
 * MAP_ENGINES_DIST names the output folder (default `dist`).
 *
 * `pnpm e2e:map-engines` runs each engine on its own, with a report of its own: the report guard
 * takes one project per report. Each engine has its own output folder, since a run clears the
 * folders of the projects it runs.
 */
const PORT = 4183;
const BASE_URL = `http://localhost:${PORT}`;
const DIST = process.env.MAP_ENGINES_DIST ?? 'dist';

export default defineConfig({
  testDir: './acceptance',
  testMatch: /map-worker\.cxf11\.ts$/,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: 'list',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: { baseURL: BASE_URL, serviceWorkers: 'block', screenshot: 'on', trace: 'retain-on-failure' },
  projects: [
    { name: 'map-chromium', outputDir: 'test-results/map-engines/chromium', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'map-firefox',
      outputDir: 'test-results/map-engines/firefox',
      use: {
        ...devices['Desktop Firefox'],
        // The GitHub runner has no GPU. Headless there, Firefox reported no WebGL 2 even with software
        // WebGL forced on, so MapLibre 6 made no map (runs 48664058702 and 48668350716). The workflow
        // therefore runs Firefox with a window on a virtual display (xvfb-run, Mesa's software GL)
        // and sets MAP_ENGINES_FIREFOX_HEADED=1; elsewhere it stays headless. The test-only
        // preference turns software WebGL on. The scenarios and the draw threshold are those of the
        // other engines; where Firefox still gives no WebGL 2, the scenarios check what such a
        // browser gets instead (`mapExpected` in the spec).
        headless: process.env.MAP_ENGINES_FIREFOX_HEADED !== '1',
        launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true } },
      },
    },
    { name: 'map-webkit', outputDir: 'test-results/map-engines/webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: `pnpm exec vite preview --port ${PORT} --strictPort --outDir ${DIST}`,
    url: BASE_URL,
    timeout: 60_000,
    reuseExistingServer: false,
  },
});
