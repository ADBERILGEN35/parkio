// MapLibre GL ships the styles for its canvas, controls, popups and attribution
// as a stylesheet. Importing this module once from any map component pulls the
// bundled CSS into the build (Vite handles the asset URL rewriting).
import {
  Map as MapLibreMap,
  setWorkerUrl,
  type RequestTransformFunction,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre 6 does not find its worker file in a bundled app, so the app names it. On the dev
// server Vite's `?worker&url` serves the file as it is. The production build answers this exact
// import in vite-plugins/mapWorker.ts instead: the worker becomes a file that imports the code it
// shares with the map library, in place of a self-contained file with a second copy of that code.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

setWorkerUrl(workerUrl);

/**
 * Whether the browser hands back what was drawn on a canvas. One that hides from trackers (Tor,
 * Firefox with `resistFingerprinting`) hands back something else, and letters that MapLibre draws on a
 * canvas and reads from it would be noise. Brave and Firefox's private windows change the last bits
 * only, which no letter shows.
 */
function readsCanvas(): boolean {
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!context) return false;
  context.fillStyle = '#0050cb';
  context.fillRect(0, 0, 4, 4);
  const { data } = context.getImageData(0, 0, 4, 4);
  return data.every((value, index) => Math.abs(value - [0, 80, 203, 255][index % 4]!) <= 8);
}

/**
 * How much closer the device's letters stand than its font sets them, in parts of their size. The
 * provider cuts the width of each of its letters to whole 24ths, and Arial and Helvetica are wider than
 * its Roboto: every label would be 5 to 6 % longer, and a street that its name just fits would lose it.
 */
const CLOSER = 0.03;

/** MapLibre draws the letters with the device's fonts when a style names no address for `glyphs`. */
function withDeviceFonts(_previous: StyleSpecification | undefined, provided: StyleSpecification): StyleSpecification {
  // The browser can take the drawing surface away from a page in the background. When it gives one back,
  // MapLibre gives the map its own style again: that one is changed already.
  if (!provided.glyphs) return provided;
  const layers = provided.layers.map((layer) => {
    if (layer.type !== 'symbol') return layer;
    const spacing = layer.layout?.['text-letter-spacing'] ?? 0;
    // An expression stays as it is: MapLibre refuses some inside another. This style has one, for
    // district names, whose letters stand far apart anyway.
    if (typeof spacing !== 'number') return layer;
    return { ...layer, layout: { ...layer.layout, 'text-letter-spacing': spacing - CLOSER } };
  });
  const style = { ...provided, layers };
  delete style.glyphs;
  return style;
}

/**
 * On a screen of double size MapLibre asks for the icon sheet of that size, 348 kB, and draws nothing
 * until it is there. The single size has a third of the bytes; its icons look a little softer.
 */
const smallIcons: RequestTransformFunction = (url, type) =>
  type?.startsWith('Sprite') ? { url: url.replace('@2x.', '.') } : undefined;

/** Whether fewer bytes are worth softer icons: the visitor saves data, or the connection is slower than 4G. */
function prefersSmallFiles(): boolean {
  const { connection } = navigator;
  return connection?.saveData === true || /[23]g$/.test(connection?.effectiveType ?? '');
}

const { setStyle } = MapLibreMap.prototype;

/**
 * Every map gets its style here, from its constructor too. The provider sends its label fonts without
 * a cache header: each new map downloaded them again, up to half a megabyte, and showed no street until
 * they were there. The request for the style stays MapLibre's own, and so do its failure and the retry.
 */
MapLibreMap.prototype.setStyle = function (style, options) {
  if (style && prefersSmallFiles()) this.setTransformRequest(smallIcons);
  // No style: the map is being removed, perhaps while its style still loads. A transform would wait for that.
  if (!style || !readsCanvas()) return setStyle.call(this, style, options);
  return setStyle.call(this, style, { ...options, transformStyle: withDeviceFonts });
};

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

let webgl2Answer: { asked: HTMLCanvasElement['getContext'] | undefined; drawable: boolean } | undefined;

/**
 * Whether this browser gives the map a WebGL 2 context. MapLibre 6 draws with WebGL 2 only (Chromium
 * 56, Safari 15, Firefox 51, while WebGL is on). Without it, MapLibre's map reports the failure from
 * inside its constructor, before anything listens, and stays empty without a word: a current browser
 * with WebGL turned off, or a GPU that the browser refuses, as on a machine without one (D-F3a).
 *
 * One context is asked for and released at once: a page holds only a few, and the map makes its own.
 * Asked once per page, and again only when `getContext` itself is replaced, as a test does.
 */
export function canDrawWebgl2(): boolean {
  const getContext = typeof HTMLCanvasElement === 'function' ? HTMLCanvasElement.prototype.getContext : undefined;
  if (!webgl2Answer || webgl2Answer.asked !== getContext) {
    webgl2Answer = { asked: getContext, drawable: drawsWebgl2() };
  }
  return webgl2Answer.drawable;
}

function drawsWebgl2(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** Why this browser cannot show the map: no module worker, or no WebGL 2. */
export type MapUnsupportedReason = 'module-worker' | 'webgl2';

/**
 * Why this browser cannot show the map, or null where it can. The worker is asked first: that costs
 * nothing, while a WebGL context starts the browser's graphics.
 */
export function mapUnsupportedReason(): MapUnsupportedReason | null {
  if (!canStartMapWorker()) return 'module-worker';
  if (!canDrawWebgl2()) return 'webgl2';
  return null;
}

const UNSUPPORTED_MESSAGES: Record<MapUnsupportedReason, string> = {
  'module-worker': "This browser cannot start the map's worker, a module worker (Chromium 80, Safari 15, Firefox 114).",
  webgl2: 'This browser gives the map no WebGL 2 context, which MapLibre 6 draws with.',
};

/**
 * What a small map throws where the browser cannot show the map. It names no missing file, so the
 * map's box (lazyMaps.tsx) offers its retry and no page reload, which could not help.
 */
export class MapUnsupportedError extends Error {
  // Declared only, set in the constructor: a class field would bring the build's field helper into
  // this chunk.
  declare readonly reason: MapUnsupportedReason;

  constructor(reason: MapUnsupportedReason) {
    super(UNSUPPORTED_MESSAGES[reason]);
    this.name = 'MapUnsupportedError';
    this.reason = reason;
  }
}

/**
 * For the small maps: they load in a box that shows "The map could not load" with a retry for any
 * error they throw (lazyMaps.tsx), so a browser that cannot show the map gets that box instead of an
 * empty map.
 */
export function assertMapSupported(): void {
  const reason = mapUnsupportedReason();
  if (reason) throw new MapUnsupportedError(reason);
}
