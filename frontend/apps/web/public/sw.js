// D-F2: the worker answers two kinds of request and leaves every other one to the browser.
// - A navigation goes to the network. Only when the network fails does the worker answer, with the
//   offline page; it never keeps a page, so a page is never older than the server's.
// - A versioned build file (/assets/ under its plain path) comes from the release's cache, or from
//   the network and is then kept.
// API calls (/api/, also when navigated to), other origins, the manifest and every unversioned
// file are not touched.
//
// The build replaces the placeholder with a digest of the release's files
// (vite-plugins/serviceWorkerVersion.ts), so every release installs a new worker with its own
// cache and the activate step drops the previous release's cache (CL-F39.3). A build with
// VITE_SERVICE_WORKER_MODE=unregister ships a worker that removes itself in place of this file.
const CACHE_VERSION = '__PARKIO_SW_VERSION__';
const CACHE_NAME = `parkio-app-shell-${CACHE_VERSION}`;
const OFFLINE_PAGE = '/offline.html';
const API_PATH = /^\/api(\/|$)/;

self.addEventListener('install', (event) => {
  // Past the browser's HTTP cache: the page this release keeps is the server's current one.
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.add(new Request(OFFLINE_PAGE, { cache: 'reload' }))));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || API_PATH.test(url.pathname)) return;

  // Any page, the sign-in pages and e-mail links included: offline, the offline page instead of
  // the browser's error (WX-22).
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_PAGE)));
    return;
  }

  // Only plain paths are kept, so the cache holds at most the files of one release.
  if (!url.pathname.startsWith('/assets/') || url.search !== '') return;

  event.respondWith(
    (async () => {
      // The page of an unregister build deletes this cache while the worker may still control the
      // tab: the worker then leaves the files to the network and fills no cache again (D-F2).
      if (!(await caches.has(CACHE_NAME))) return fetch(request);
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })(),
  );
});
