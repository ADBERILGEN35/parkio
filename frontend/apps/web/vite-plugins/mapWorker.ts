import type { Plugin, Rollup } from 'vite';
import { modulePath } from './bootAssets';

type OutputBundle = Rollup.OutputBundle;
type OutputChunk = Rollup.OutputChunk;

/**
 * MapLibre 6 is three files: the map (`maplibre-gl.mjs`), its worker (`maplibre-gl-worker.mjs`)
 * and the code both of them import (`maplibre-gl-shared.mjs`, about 137 kB compressed). The map
 * starts the worker as a module worker, so with MapLibre's own package the browser fetches the
 * shared file once and both sides use it.
 *
 * Vite's `?worker&url` bundles a worker on its own for a production build. The output then held
 * the shared code twice, in the map library's chunk and again in a self-contained worker file, and
 * every visitor who opened a map downloaded both copies.
 *
 * For the production build this plugin answers the worker import of
 * `src/components/map/maplibreSetup.ts` itself. The worker becomes one more entry of the app's own
 * build and keeps its import of the shared code, which `manualChunks` in vite.config.ts puts in a
 * chunk of its own (`maplibre-shared`) that the map library's chunk imports as well. The dev
 * server and the unit tests keep Vite's `?worker&url`.
 *
 * A module worker that imports a file needs a browser with module workers: Chromium 80, Safari 15,
 * Firefox 114. MapLibre 6 itself needs WebGL 2 and `Object.hasOwn` (Chromium 93, Safari 15.4,
 * Firefox 92), so the map was out of reach below those already. That leaves Firefox 92 to 113:
 * there the self-contained file ran as a classic worker, and this worker does not start. MapLibre
 * reports nothing then, so the maps ask the browser first (`canStartMapWorker` in maplibreSetup.ts)
 * and say that the map could not load instead of staying empty (D-F3a). frontend/README.md names
 * the supported browsers.
 *
 * The worker runs without a document and must load nothing but itself and the shared code. The
 * plugin fails the build when the worker's file or a file it imports holds anything else (say
 * because a `manualChunks` change put the shared code back into the map library's chunk), when the
 * map library is in the build without this worker, and when a self-contained worker file is
 * emitted next to it.
 */
export const MAP_WORKER_IMPORT = 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

const MAP_WORKER_URL = '\0parkio:map-worker-url';

const mapFile = (name: string) => new RegExp(String.raw`/node_modules/maplibre-gl/dist/${name}\.mjs$`);
const MAP_LIBRARY_MODULE = mapFile('maplibre-gl');
const MAP_WORKER_MODULE = mapFile('maplibre-gl-worker');
const MAP_SHARED_MODULE = mapFile('maplibre-gl-shared');

/** The map library itself, which only the page loads. */
export const isMapLibraryModule = (id: string) => MAP_LIBRARY_MODULE.test(modulePath(id));

/** The worker's own module: a file of its own, which the map starts as a module worker. */
export const isMapWorkerModule = (id: string) => MAP_WORKER_MODULE.test(modulePath(id));

/** The code the map and its worker both import: one chunk, loaded by both. */
export const isMapSharedModule = (id: string) => MAP_SHARED_MODULE.test(modulePath(id));

const isChunk = (item: OutputBundle[string] | undefined): item is OutputChunk => item?.type === 'chunk';

/** The first few of a list of module ids or file names, without the NUL that starts a virtual module's id. */
const listed = (ids: readonly string[]) =>
  ids
    .slice(0, 3)
    .map((id) => modulePath(id).replaceAll('\0', ''))
    .join(', ') + (ids.length > 3 ? ` and ${ids.length - 3} more` : '');

/**
 * What is wrong with the files the worker loads, if anything. They are the worker's file and
 * everything it imports statically. The worker's file must hold the worker module alone, a file it
 * imports must hold the shared module alone, and none of them may import on demand.
 */
export function mapWorkerProblems(bundle: OutputBundle, workerFileName: string): string[] {
  const problems: string[] = [];
  const loaded = new Map<string, OutputChunk>();
  const add = (fileName: string, importer: string) => {
    if (loaded.has(fileName)) return;
    const chunk = bundle[fileName];
    if (!isChunk(chunk)) {
      problems.push(
        fileName === importer
          ? `${fileName} is not a chunk of this build`
          : `${importer} imports ${fileName}, which is not a chunk of this build`,
      );
      return;
    }
    loaded.set(fileName, chunk);
    chunk.imports.forEach((imported) => add(imported, fileName));
  };
  add(workerFileName, workerFileName);

  for (const chunk of loaded.values()) {
    const belongs = chunk.fileName === workerFileName ? isMapWorkerModule : isMapSharedModule;
    const foreign = chunk.moduleIds.filter((id) => !belongs(id));
    if (foreign.length > 0) problems.push(`the worker loads ${chunk.fileName}, which holds ${listed(foreign)}`);
    if (chunk.dynamicImports.length > 0) {
      problems.push(`the worker loads ${chunk.fileName}, which imports on demand: ${listed(chunk.dynamicImports)}`);
    }
  }
  const worker = loaded.get(workerFileName);
  if (worker) {
    if (!worker.moduleIds.some(isMapWorkerModule)) problems.push(`${workerFileName} does not hold the worker module`);
    const imported = [...loaded.values()].filter((chunk) => chunk !== worker);
    if (!imported.some((chunk) => chunk.moduleIds.some(isMapSharedModule))) {
      problems.push(`${workerFileName} imports no file with the shared module`);
    }
  }
  return problems;
}

/** Self-contained worker files: MapLibre's shared code a second time (what `?worker&url` emits). */
export function selfContainedMapWorkers(bundle: OutputBundle): string[] {
  return Object.values(bundle)
    .filter((item) => item.type === 'asset' && /(^|\/)maplibre-gl-worker[^/]*\.js$/.test(item.fileName))
    .map((item) => item.fileName);
}

/** Whether the build holds the map library, and so needs its worker. */
export function holdsMapLibrary(bundle: OutputBundle): boolean {
  return Object.values(bundle)
    .filter(isChunk)
    .some((chunk) => chunk.moduleIds.some(isMapLibraryModule));
}

export function mapWorkerPlugin(): Plugin {
  let workerModule: string | undefined;
  let workerReference: string | undefined;
  return {
    name: 'parkio-map-worker',
    apply: 'build',
    enforce: 'pre',
    buildStart() {
      // The emitted file belongs to one build. The resolved worker file is kept: in a watch run
      // Rollup answers the import of an unchanged file from its cache, without `resolveId`, and
      // still loads the module.
      workerReference = undefined;
    },
    async resolveId(source, importer, options) {
      if (source !== MAP_WORKER_IMPORT) return null;
      const file = source.slice(0, source.indexOf('?'));
      const resolved = await this.resolve(file, importer, { ...options, skipSelf: true });
      if (!resolved || !isMapWorkerModule(resolved.id)) {
        this.error(`${file} resolved to ${resolved?.id ?? 'nothing'}, not to MapLibre's worker file`);
      }
      workerModule = resolved.id;
      return MAP_WORKER_URL;
    },
    load(id) {
      if (id !== MAP_WORKER_URL) return null;
      if (!workerModule) this.error('the map worker import was loaded before it was resolved');
      // An entry of its own, never a container for other chunks' code: no other chunk gets an
      // import from the worker's file.
      workerReference = this.emitFile({
        type: 'chunk',
        id: workerModule,
        name: 'maplibre-gl-worker',
        preserveSignature: 'strict',
      });
      // Rollup writes this as `new URL('<file>', import.meta.url).href`: the worker's address next
      // to the chunk that holds this module.
      return `export default import.meta.ROLLUP_FILE_URL_${workerReference};`;
    },
    generateBundle: {
      // After Vite's worker plugin, which adds the files of `?worker` imports in this hook.
      order: 'post',
      handler(_options, bundle) {
        const problems = selfContainedMapWorkers(bundle).map(
          (fileName) => `${fileName} is a self-contained worker file with a second copy of MapLibre's shared code`,
        );
        if (workerReference) {
          problems.push(...mapWorkerProblems(bundle, this.getFileName(workerReference)));
        } else if (holdsMapLibrary(bundle)) {
          problems.push(`the map library is in the build, but nothing imports its worker as '${MAP_WORKER_IMPORT}'`);
        }
        if (problems.length > 0) {
          this.error(
            `the map's worker is not built as vite-plugins/mapWorker.ts describes:\n  ${problems.join('\n  ')}\n` +
              'The worker must load only its own module and the code it shares with the map library ' +
              '(it runs without a document, and every map would download anything else as well). ' +
              `Import it as '${MAP_WORKER_IMPORT}' (src/components/map/maplibreSetup.ts), keep the ` +
              'worker module out of manualChunks and the shared module in a chunk of its own (vite.config.ts).',
          );
        }
      },
    },
  };
}
