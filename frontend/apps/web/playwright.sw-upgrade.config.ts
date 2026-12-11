import { defineConfig, devices } from '@playwright/test';

/**
 * Service-worker acceptance. CL-F39.3 (`e2e/service-worker-upgrade.spec.ts`): synthetic releases,
 * the D-F2 kill switch among them. D-F2 (`e2e/service-worker-build.spec.ts`): the app built with
 * VITE_SERVICE_WORKER_MODE=on, which that spec builds itself. Each spec serves its releases from
 * its own local server, so no web server is configured.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: /service-worker-(upgrade|build)\.spec\.ts/,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: 'list',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'sw-upgrade-chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
