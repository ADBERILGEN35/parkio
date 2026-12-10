import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { Rollup } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  MAP_WORKER_IMPORT,
  holdsMapLibrary,
  isMapLibraryModule,
  isMapSharedModule,
  isMapWorkerModule,
  mapWorkerPlugin,
  mapWorkerProblems,
  selfContainedMapWorkers,
} from '../vite-plugins/mapWorker';

const require = createRequire(import.meta.url);
const mapLibreDist = join(dirname(require.resolve('maplibre-gl/package.json')), 'dist');

const DIST = '/repo/frontend/node_modules/maplibre-gl/dist';
const LIBRARY = `${DIST}/maplibre-gl.mjs`;
const WORKER = `${DIST}/maplibre-gl-worker.mjs`;
const SHARED = `${DIST}/maplibre-gl-shared.mjs`;
const REACT = '/repo/frontend/node_modules/react/index.js';

function chunk(fileName: string, moduleIds: string[], imports: string[] = [], dynamicImports: string[] = []) {
  return { type: 'chunk', fileName, moduleIds, imports, dynamicImports } as unknown as Rollup.OutputChunk;
}

function asset(fileName: string) {
  return { type: 'asset', fileName, source: '' } as unknown as Rollup.OutputAsset;
}

function bundleOf(...items: (Rollup.OutputChunk | Rollup.OutputAsset)[]) {
  return Object.fromEntries(items.map((item) => [item.fileName, item])) as Rollup.OutputBundle;
}

/** The plugin's hooks, called as Rollup calls them, with the part of its context that they use. */
function workerPluginRun() {
  const plugin = mapWorkerPlugin();
  const emitted: Rollup.EmittedFile[] = [];
  const context = {
    resolve: async (source: string) => ({ id: `${DIST}/${source.split('/').pop()}` }),
    emitFile: (file: Rollup.EmittedFile) => `file${emitted.push(file)}`,
    error: (message: string): never => {
      throw new Error(message);
    },
  };
  const call = (hook: unknown, ...args: unknown[]) =>
    (hook as (this: typeof context, ...args: unknown[]) => unknown).apply(context, args);
  return {
    emitted,
    buildStart: () => call(plugin.buildStart),
    resolveId: (source: string) => call(plugin.resolveId, source, '/repo/frontend/apps/web/src/setup.ts', {}),
    load: (id: string) => call(plugin.load, id),
  };
}

const workerFile = 'assets/maplibre-gl-worker-1.js';
const sharedChunk = chunk('assets/maplibre-shared-1.js', [SHARED]);
const libraryChunk = chunk('assets/maplibre-1.js', [LIBRARY], ['assets/maplibre-shared-1.js', 'assets/react-vendor-1.js']);
const reactChunk = chunk('assets/react-vendor-1.js', [REACT]);

describe("the map's worker in the production build", () => {
  it("knows MapLibre's three files wherever the package is installed", () => {
    // The isolated install of the image build keeps the package under .pnpm; Windows ids use backslashes.
    const isolated = '/app/frontend/node_modules/.pnpm/maplibre-gl@6.4.1/node_modules/maplibre-gl/dist';
    for (const dist of [DIST, isolated, 'C:\\repo\\frontend\\node_modules\\maplibre-gl\\dist']) {
      const separator = dist.includes('\\') ? '\\' : '/';
      expect(isMapLibraryModule(`${dist}${separator}maplibre-gl.mjs`)).toBe(true);
      expect(isMapWorkerModule(`${dist}${separator}maplibre-gl-worker.mjs`)).toBe(true);
      expect(isMapSharedModule(`${dist}${separator}maplibre-gl-shared.mjs`)).toBe(true);
    }
    expect(isMapWorkerModule(`${WORKER}?worker&url`)).toBe(true);
    expect(isMapLibraryModule(WORKER)).toBe(false);
    expect(isMapLibraryModule(SHARED)).toBe(false);
    expect(isMapWorkerModule(LIBRARY)).toBe(false);
    expect(isMapSharedModule(LIBRARY)).toBe(false);
    expect(isMapLibraryModule(`${DIST}/maplibre-gl.css`)).toBe(false);
    expect(isMapLibraryModule(`${DIST}/maplibre-gl-dev.mjs`)).toBe(false);
    expect(isMapSharedModule('/repo/frontend/apps/web/src/maplibre-gl-shared.mjs')).toBe(false);
  });

  it('is imported by the app with exactly the address the plugin answers', () => {
    const setup = readFileSync(resolve(__dirname, './components/map/maplibreSetup.ts'), 'utf8');
    expect(setup).toContain(`import workerUrl from '${MAP_WORKER_IMPORT}';`);
  });

  it("relies on how MapLibre's package is laid out and how it starts its worker", () => {
    // If a MapLibre upgrade changes any of this, read vite-plugins/mapWorker.ts again before keeping it.
    const source = (file: string) => readFileSync(join(mapLibreDist, file), 'utf8');
    const staticImports = (code: string) =>
      [...code.matchAll(/(?:^|[;\n}])\s*import\s*(?:[^"'`;()]*?\bfrom\s*)?(["'`])([^"'`]+)\1/g)].map((match) => match[2]);

    const library = source('maplibre-gl.mjs');
    expect(staticImports(library)).toEqual(['./maplibre-gl-shared.mjs']);
    expect(staticImports(source('maplibre-gl-worker.mjs'))).toEqual(['./maplibre-gl-shared.mjs']);
    expect(staticImports(source('maplibre-gl-shared.mjs'))).toEqual([]);
    // A module worker for every address that does not end in .cjs, so for the build's .js file too.
    // Patterns, since the package is minified: a release may rename the variable or change the quotes.
    expect(library).toMatch(/new Worker\(\s*[\w$]+\s*,\s*\{\s*type\s*:\s*(["'`])module\1\s*\}\s*\)/);
    expect(library).toMatch(/\.endsWith\(\s*(["'`])\.cjs\1\s*\)/);
  });

  it('answers the import in every build of a watch run', async () => {
    const run = workerPluginRun();
    run.buildStart();
    expect(await run.resolveId('./other.ts?worker&url')).toBeNull();
    expect(run.load(`${DIST}/maplibre-gl.mjs`)).toBeNull();
    const id = (await run.resolveId(MAP_WORKER_IMPORT)) as string;
    expect(id).toEqual(expect.any(String));
    expect(run.load(id)).toBe('export default import.meta.ROLLUP_FILE_URL_file1;');

    // The next build: Rollup answers the import of the unchanged file from its cache, so the plugin
    // is not asked to resolve it again, and the module is loaded again.
    run.buildStart();
    expect(run.load(id)).toBe('export default import.meta.ROLLUP_FILE_URL_file2;');
    const workerEntry = { type: 'chunk', id: WORKER, name: 'maplibre-gl-worker', preserveSignature: 'strict' };
    expect(run.emitted).toEqual([workerEntry, workerEntry]);
  });

  it('accepts a worker file that holds the worker and imports a file with the shared code alone', () => {
    const bundle = bundleOf(chunk(workerFile, [WORKER], [sharedChunk.fileName]), sharedChunk, libraryChunk, reactChunk);
    expect(mapWorkerProblems(bundle, workerFile)).toEqual([]);
    expect(selfContainedMapWorkers(bundle)).toEqual([]);
    expect(holdsMapLibrary(bundle)).toBe(true);
  });

  it("refuses shared code in the map library's chunk, which would bring the library into the worker", () => {
    const merged = chunk('assets/maplibre-1.js', [LIBRARY, SHARED, '\0vite/preload-helper.js'], [reactChunk.fileName]);
    const bundle = bundleOf(chunk(workerFile, [WORKER], [merged.fileName]), merged, reactChunk);
    expect(mapWorkerProblems(bundle, workerFile)).toEqual([
      `the worker loads assets/maplibre-1.js, which holds ${LIBRARY}, vite/preload-helper.js`,
      `the worker loads assets/react-vendor-1.js, which holds ${REACT}`,
    ]);
  });

  it('refuses other code in the worker file and in the shared file, and imports on demand', () => {
    const crowdedWorker = chunk(workerFile, [WORKER, REACT], [sharedChunk.fileName], ['assets/extra-1.js']);
    expect(mapWorkerProblems(bundleOf(crowdedWorker, sharedChunk), workerFile)).toEqual([
      `the worker loads ${workerFile}, which holds ${REACT}`,
      `the worker loads ${workerFile}, which imports on demand: assets/extra-1.js`,
    ]);

    const crowdedShared = chunk(sharedChunk.fileName, [SHARED, REACT]);
    expect(mapWorkerProblems(bundleOf(chunk(workerFile, [WORKER], [crowdedShared.fileName]), crowdedShared), workerFile)).toEqual([
      `the worker loads ${crowdedShared.fileName}, which holds ${REACT}`,
    ]);
  });

  it('refuses a worker file without the worker module or without a file of shared code', () => {
    // The worker module in a manual chunk: its entry file is then an empty file that imports it.
    const moved = chunk('assets/vendor-1.js', [WORKER], [sharedChunk.fileName]);
    expect(mapWorkerProblems(bundleOf(chunk(workerFile, [], [moved.fileName]), moved, sharedChunk), workerFile)).toEqual([
      `the worker loads assets/vendor-1.js, which holds ${WORKER}`,
      `${workerFile} does not hold the worker module`,
    ]);

    const selfContained = chunk(workerFile, [WORKER, SHARED]);
    expect(mapWorkerProblems(bundleOf(selfContained), workerFile)).toEqual([
      `the worker loads ${workerFile}, which holds ${SHARED}`,
      `${workerFile} imports no file with the shared module`,
    ]);
  });

  it('refuses a worker file that the build did not write as a chunk', () => {
    expect(mapWorkerProblems(bundleOf(sharedChunk), workerFile)).toEqual([`${workerFile} is not a chunk of this build`]);
    expect(mapWorkerProblems(bundleOf(asset(workerFile)), workerFile)).toEqual([`${workerFile} is not a chunk of this build`]);
    const dangling = chunk(workerFile, [WORKER], ['assets/gone-1.js']);
    expect(mapWorkerProblems(bundleOf(dangling), workerFile)).toEqual([
      `${workerFile} imports assets/gone-1.js, which is not a chunk of this build`,
      `${workerFile} imports no file with the shared module`,
    ]);
  });

  it('finds a self-contained worker file, which holds the shared code a second time', () => {
    const bundle = bundleOf(
      asset('assets/maplibre-gl-worker-D1Pf22Ev.js'),
      asset('assets/maplibre-1.css'),
      asset('assets/other-worker-1.js'),
      chunk(workerFile, [WORKER], [sharedChunk.fileName]),
      sharedChunk,
    );
    expect(selfContainedMapWorkers(bundle)).toEqual(['assets/maplibre-gl-worker-D1Pf22Ev.js']);
  });

  it('knows whether a build holds the map library at all', () => {
    expect(holdsMapLibrary(bundleOf(libraryChunk, sharedChunk))).toBe(true);
    expect(holdsMapLibrary(bundleOf(reactChunk, sharedChunk, asset('assets/maplibre-1.css')))).toBe(false);
  });
});
