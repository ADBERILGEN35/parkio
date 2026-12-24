import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { bootAssetsPlugin } from './vite-plugins/bootAssets';
import { brotliAssetsPlugin } from './vite-plugins/brotliAssets';
import { exploreListPlugin } from './vite-plugins/exploreList';
import { fileAddressPlugin } from './vite-plugins/fileAddress';
import { isMapSharedModule, isMapWorkerModule, mapWorkerPlugin } from './vite-plugins/mapWorker';
import { productionBuildsPlugin } from './vite-plugins/productionBuilds';
import { isSharedPackageSource } from './vite-plugins/sharedPackages';
import { serviceWorkerVersionPlugin } from './vite-plugins/serviceWorkerVersion';
import { authPagesFilePlugin, staffOnDemandPlugin } from './vite-plugins/staffOnDemand';

const errorReportingProvider = process.env.VITE_FRONTEND_ERROR_REPORTING ?? 'disabled';
const sourcemap = errorReportingProvider === 'disabled' ? false : 'hidden';

const packagesRoot = path.resolve(__dirname, '../../packages');

export default defineConfig({
  plugins: [
    react(),
    productionBuildsPlugin(),
    fileAddressPlugin(),
    mapWorkerPlugin(),
    serviceWorkerVersionPlugin(),
    staffOnDemandPlugin(),
    authPagesFilePlugin(),
    bootAssetsPlugin(path.resolve(__dirname, 'bundle-budget.json')),
    exploreListPlugin(),
    brotliAssetsPlugin(),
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
      treeshake: {
        // The shared packages' modules only declare things (schemas built with zod calls among
        // them), but Rollup keeps any module-level call it cannot prove pure: without this every
        // schema behind a package's barrel ships with the first import of that package.
        moduleSideEffects: (id) => !isSharedPackageSource(id, packagesRoot),
      },
      input: {
        app: path.resolve(__dirname, 'index.html'),
        explore: path.resolve(__dirname, 'explore/index.html'),
      },
      output: {
        // Each small chunk costs a request and its own compression overhead. Rollup folds chunks
        // under 3 kB into a neighbour when no module with side effects would run earlier; a small
        // shared helper can thereby join a start-up chunk. Above 3 kB it also folded the
        // administrator pages into the start-up files, which the boot-assets plugin now refuses.
        experimentalMinChunkSize: 3000,
        // A merged chunk takes the name of any one of its parts; the start-up one keeps its own.
        chunkFileNames: (chunk) =>
          chunk.moduleIds.some((id) => /[\\/]src[\\/]app[\\/]runtime\.ts$/.test(id))
            ? 'assets/runtime-[hash].js'
            : 'assets/[name]-[hash].js',
        manualChunks(id) {
          if (id.includes('vite/preload-helper')) {
            return 'vite-preload';
          }
          // The script of both HTML entries, with its stylesheet. Without a chunk of its own it
          // took the name of a module folded into it: registerServiceWorker-*.js and *.css (WX-31).
          if (/[\\/]src[\\/]main\.tsx$/.test(id)) {
            return 'main';
          }
          // The map's worker is a file of its own, and the code it shares with the map library is
          // a chunk both import. In the library's chunk that code would bring the whole library
          // into the worker (vite-plugins/mapWorker.ts).
          if (isMapWorkerModule(id)) {
            return undefined;
          }
          if (isMapSharedModule(id)) {
            return 'maplibre-shared';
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
          // Loaded with the first page that has a form: the start-up files have none.
          if (/node_modules\/(react-hook-form|@hookform)\//.test(id)) {
            return 'form-vendor';
          }
          // Libraries every start-up needs. In a chunk of their own they keep its name (and the
          // browser's cached copy) across releases that change only app code.
          if (/node_modules\/(axios|zod|i18next|react-i18next|sonner)\//.test(id)) {
            return 'lib-vendor';
          }
        },
      },
    },
  },
});
