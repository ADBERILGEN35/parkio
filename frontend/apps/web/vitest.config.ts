import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { fileAddressPlugin } from './vite-plugins/fileAddress';

export default defineConfig({
  plugins: [react(), fileAddressPlugin()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    // Every test starts with the real functions (restoreMocks) and without the calls of an earlier test
    // (clearMocks), or "was called" could pass wrongly: `vi.restoreAllMocks()` in a test file leaves the
    // calls of a plain `vi.fn()`.
    restoreMocks: true,
    clearMocks: true,
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    // Unit/component tests live under src/. The Playwright smoke spec
    // (`e2e/*.spec.ts`) is run separately via `pnpm e2e`, never by Vitest.
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
  },
});
