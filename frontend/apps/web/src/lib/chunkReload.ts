/**
 * Files of lazy chunks that did not arrive. The one guarded automatic reload for a file of an older
 * release that no longer exists (a deploy since the page loaded), used by the error boundary for
 * lazy pages and by the language switch for the English catalogue; and a new request for a map
 * stylesheet that failed earlier on the page, which Vite does not make.
 */

/** Holds the time of this tab's last automatic reload, across the reload itself. */
export const CHUNK_RELOAD_KEY = 'parkio.chunk-reload-attempted';
/**
 * At most one automatic reload in this long. A chunk that is still missing after the reload fails
 * again within seconds, and then the fallback shows instead of another reload.
 */
const CHUNK_RELOAD_INTERVAL_MS = 5 * 60_000;
const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  // Firefox
  /error loading dynamically imported module/i,
  /loading chunk \d+ failed/i,
  /loading css chunk \d+ failed/i,
  /importing a module script failed/i,
  // Vite, for the stylesheet of a lazy chunk
  /unable to preload css/i,
];

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function isChunkLoadError(error: unknown): boolean {
  const normalized = toError(error);
  const text = `${normalized.name} ${normalized.message}`;
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(text));
}

/** Whether an automatic reload may happen now; if so, it is recorded as this tab's last one. */
export function claimChunkReload(): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    // A reload cannot fetch the missing file now: it would swap the app for the browser's offline
    // page. The fallback shows, and the reload is kept for when the connection is back.
    return false;
  }
  try {
    const lastReloadAt = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY));
    if (Math.abs(Date.now() - lastReloadAt) < CHUNK_RELOAD_INTERVAL_MS) {
      return false;
    }
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    return true;
  } catch {
    // Storage is blocked, so the reload could not be remembered: every page load would repeat it.
    return false;
  }
}

/** The file a failed import or stylesheet preload names, if any. */
export function failedFileUrl(error: unknown): string | null {
  for (let current = error; current instanceof Error; current = current.cause) {
    const match = /(?:https?:\/\/[^\s'"]+|\/[^\s'"]+)\.(?:js|css)\b/.exec(current.message);
    if (match) return match[0];
  }
  return null;
}

/** How long the check of a failed file may take: the start-up waits for it. */
export const FILE_CHECK_TIMEOUT_MS = 3_000;

/**
 * Whether the file is gone from the server, asked past every cache: a 404 (or 410) means a deploy
 * replaced it; anything else (no answer in time, a 5xx, the file there after all) is a failed
 * request. An error that names no file (WebKit's "Importing a module script failed.") is unknown.
 */
export function failedFileState(error: unknown): Promise<'gone' | 'failed' | 'unknown'> {
  const url = failedFileUrl(error);
  if (!url) return Promise.resolve('unknown');
  // A race against a timer, not AbortSignal.timeout: every browser keeps the limit (Safari 14 too).
  return Promise.race([
    fetch(url, { method: 'HEAD', cache: 'no-store' }).then(
      (response) => (response.status === 404 || response.status === 410 ? 'gone' : 'failed'),
      () => 'failed' as const,
    ),
    new Promise<'failed'>((resolve) => setTimeout(resolve, FILE_CHECK_TIMEOUT_MS, 'failed')),
  ]);
}

/**
 * Stylesheets of map imports whose request failed, each with the request that is asking for it
 * again while there is one. Vite asks for a chunk's stylesheet once per page and remembers that it
 * asked, so the next import that needs the same stylesheet runs without it. For a map that is a
 * map drawn with its pins far off their place.
 */
const failedStylesheets = new Map<string, Promise<void> | null>();

/**
 * Asks again, with a copy of the failed link that Vite left in the page, or with a new link of the
 * same kind when that one is gone. Two imports that need the stylesheet at the same time wait for
 * the same request.
 */
function requestStylesheet(href: string): Promise<void> {
  const asking = failedStylesheets.get(href);
  if (asking) return asking;
  const request = new Promise<void>((resolve, reject) => {
    const failed = document.querySelector<HTMLLinkElement>(`link[rel="stylesheet"][href="${href}"]`);
    // The tag name in upper case, which an HTML document reads as lower case: the icon font's scan
    // of the source (scripts/icon-font/subset.ts) takes every quoted icon name for one it draws.
    const link = failed
      ? (failed.cloneNode() as HTMLLinkElement)
      : Object.assign(document.createElement('LINK') as HTMLLinkElement, {
          rel: 'stylesheet',
          crossOrigin: '',
          href,
        });
    link.onload = () => {
      failedStylesheets.delete(href);
      resolve();
    };
    link.onerror = () => {
      failedStylesheets.set(href, null);
      reject(new Error(`Unable to preload CSS for ${href}`));
    };
    if (failed) failed.replaceWith(link);
    else document.head.append(link);
  });
  failedStylesheets.set(href, request);
  return request;
}

/**
 * An import that first asks again for every map stylesheet that failed earlier on this page: Vite
 * would not, and the map would be drawn without it. When one fails again the import fails too,
 * with an error worded as Vite's for a stylesheet (Vite's `vite:preloadError` event does not
 * fire), so the caller handles it as it handles the first failure. A stylesheet that fails in this
 * import is remembered for the next one. A first request that is still under way when the import
 * runs is not waited for, by Vite or here: if it then fails, that map is drawn without its
 * stylesheet.
 */
export function withFailedStylesheets<T>(load: () => Promise<T>): () => Promise<T> {
  return async () => {
    await Promise.all([...failedStylesheets.keys()].map(requestStylesheet));
    try {
      return await load();
    } catch (error) {
      const file = failedFileUrl(error);
      if (file?.endsWith('.css')) failedStylesheets.set(file, null);
      throw error;
    }
  };
}
