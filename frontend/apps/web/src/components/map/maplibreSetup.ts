// MapLibre GL ships the styles for its canvas, controls, popups and attribution
// as a stylesheet. Importing this module once from any map component pulls the
// bundled CSS into the build (Vite handles the asset URL rewriting).
import { setWorkerUrl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre 6 does not find its worker file in a bundled app, so the app names it. On the dev
// server Vite's `?worker&url` serves the file as it is. The production build answers this exact
// import in vite-plugins/mapWorker.ts instead: the worker becomes a file that imports the code it
// shares with the map library, in place of a self-contained file with a second copy of that code.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

setWorkerUrl(workerUrl);

/** An address that no browser can parse: a worker asked for with it fails before anything is fetched. */
const UNPARSABLE_ADDRESS = 'http://[';

let answer: { asked: typeof Worker | undefined; startable: boolean } | undefined;

/**
 * Whether this browser can start the map's worker (D-F3a). The worker is a module worker, which
 * Chromium 80, Safari 15 and Firefox 114 start. An older browser either does not read the worker's
 * `type` option and runs the file as a classic script, which stops at its first `import`, or refuses
 * a module worker with a TypeError. MapLibre then starts a classic worker, which stops the same way,
 * and it listens for neither failure: the map would stay empty without a word.
 *
 * The browser is asked for a module worker at an address it cannot parse. It reads the options
 * first, refuses a module worker that it cannot start, and only then stops at the address with a
 * SyntaxError. So nothing is fetched, no worker starts and the content security policy is not
 * involved. Asked once per page, and again only when `Worker` itself is replaced, as a test does.
 */
export function canStartMapWorker(): boolean {
  const WorkerClass: typeof Worker | undefined = globalThis.Worker;
  // `!answer` first: with no `Worker` at all, `asked` and `WorkerClass` are both undefined.
  if (!answer || answer.asked !== WorkerClass) {
    answer = { asked: WorkerClass, startable: startsModuleWorker(WorkerClass) };
  }
  return answer.startable;
}

function startsModuleWorker(WorkerClass: typeof Worker | undefined): boolean {
  if (typeof WorkerClass !== 'function') return false;
  let typeRead = false;
  const options: WorkerOptions = {
    get type() {
      typeRead = true;
      return 'module' as const;
    },
  };
  try {
    new WorkerClass(UNPARSABLE_ADDRESS, options).terminate();
  } catch (error) {
    // The address's SyntaxError comes after the browser accepted the type; anything else is a refusal.
    return typeRead && (error as { name?: unknown } | null)?.name === 'SyntaxError';
  }
  return typeRead;
}

/**
 * What a small map throws where the browser cannot start the map's worker. It names no missing file,
 * so the map's box (lazyMaps.tsx) offers its retry and no page reload, which could not help.
 */
export class MapWorkerUnavailableError extends Error {
  constructor() {
    super("This browser cannot start the map's worker, a module worker (Chromium 80, Safari 15, Firefox 114).");
    // Set in the constructor: a class field would bring the build's field helper into this chunk.
    this.name = 'MapWorkerUnavailableError';
  }
}

/**
 * For the small maps: they load in a box that shows "The map could not load" with a retry for any
 * error they throw (lazyMaps.tsx), so a browser that cannot start the map's worker gets that box
 * instead of an empty map.
 */
export function assertMapWorker(): void {
  if (!canStartMapWorker()) throw new MapWorkerUnavailableError();
}
