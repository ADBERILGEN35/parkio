import { defineConfig, devices } from '@playwright/test';

/**
 * D-F3a: the built map in Firefox and WebKit, with Chromium as the control
 * (`.github/workflows/web-map-engines.yml`). The map's worker is a module worker that imports the
 * code it shares with the map library (vite-plugins/mapWorker.ts, #961); the dev server serves
 * MapLibre's own files instead, so these runs serve a production build with `vite preview`.
 *
 * The scenarios are `acceptance/map-worker.cxf11.ts`: tiles that only the worker asks for, the tile
 * notice for refused tiles, the colour of the fixture layer that the worker prepared on the canvas,
 * and the "could not load" states of a browser without module workers. Every API call and every
 * fixture tile is answered with page.route, and requests to other hosts are refused. Service workers
 * are blocked: a request that the app's service worker answered would not reach the routes.
 *
 * Build first, with the API base `http://localhost:4183/api/v1` and a synthetic map key:
 * MAP_ENGINES_DIST names the output folder (default `dist`).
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
  outputDir: 'test-results/map-engines',
  use: { baseURL: BASE_URL, serviceWorkers: 'block', screenshot: 'on', trace: 'retain-on-failure' },
  projects: [
    { name: 'map-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'map-firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'map-webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: `pnpm exec vite preview --port ${PORT} --strictPort --outDir ${DIST}`,
    url: BASE_URL,
    timeout: 60_000,
    reuseExistingServer: false,
  },
});
