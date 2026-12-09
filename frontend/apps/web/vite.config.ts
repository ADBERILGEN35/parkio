import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { bootAssetsPlugin } from './vite-plugins/bootAssets';
import { serviceWorkerVersionPlugin } from './vite-plugins/serviceWorkerVersion';

const errorReportingProvider = process.env.VITE_FRONTEND_ERROR_REPORTING ?? 'disabled';
const sourcemap = errorReportingProvider === 'disabled' ? false : 'hidden';

export default defineConfig({
  plugins: [
    react(),
    serviceWorkerVersionPlugin(),
    bootAssetsPlugin(path.resolve(__dirname, 'bundle-budget.json')),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    fs: {
      allow: [path.resolve(__dirname, '../..')],
    },
  },
  build: {
    sourcemap,
    // Every supported browser preloads modules itself; the polyfill would only add bytes.
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 650,
    rollupOptions: {
      input: {
        app: path.resolve(__dirname, 'index.html'),
        explore: path.resolve(__dirname, 'explore/index.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('vite/preload-helper')) {
            return 'vite-preload';
          }
          if (id.includes('node_modules/maplibre-gl') || id.includes('node_modules/react-map-gl')) {
            return 'maplibre';
          }
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/react-router-dom/')
          ) {
            return 'react-vendor';
          }
          if (id.includes('node_modules/@tanstack/react-query') || id.includes('node_modules/zustand')) {
            return 'app-vendor';
          }
          // Libraries every start-up needs. In a chunk of their own they keep its name (and the
          // browser's cached copy) across releases that change only app code.
          if (/node_modules\/(axios|react-hook-form|@hookform|zod|i18next|react-i18next|sonner)\//.test(id)) {
            return 'lib-vendor';
          }
        },
      },
    },
  },
});
