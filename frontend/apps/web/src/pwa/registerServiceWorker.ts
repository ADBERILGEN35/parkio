/**
 * D-F2: what the page does about the service worker, set when the bundle is built
 * (`VITE_SERVICE_WORKER_MODE`; the web image builds with `on`, see frontend/apps/web/Dockerfile).
 * - `on`: register /sw.js once the page has loaded. main.tsx awaits its imports before it calls
 *   this, and the load event usually fires before that (E2E-WE-18), so a page that has already
 *   loaded registers at once.
 * - `unregister`: remove this site's worker and the caches it filled. The build ships a /sw.js
 *   that does the same in every browser that has the worker (vite-plugins/serviceWorkerVersion.ts).
 * - `off`, and an unset value: nothing.
 * A development build never registers: the dev server serves the worker without its version.
 */
export type ServiceWorkerMode = 'on' | 'off' | 'unregister';

/** The start of the name of every cache public/sw.js fills. */
export const WORKER_CACHE_PREFIX = 'parkio-app-shell-';

/** The build refuses any other value (vite-plugins/serviceWorkerVersion.ts). */
export function serviceWorkerMode(value: string | undefined): ServiceWorkerMode {
  return value === 'on' || value === 'unregister' ? value : 'off';
}

export function registerServiceWorker(
  mode: ServiceWorkerMode = serviceWorkerMode(import.meta.env.VITE_SERVICE_WORKER_MODE),
  production: boolean = import.meta.env.PROD,
) {
  if (!production || mode === 'off' || !('serviceWorker' in navigator)) return;

  if (mode === 'unregister') {
    void removeServiceWorker().catch((error: unknown) => {
      console.warn('[pwa] Service worker removal failed', error);
    });
    return;
  }

  const register = () => {
    void navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
      console.warn('[pwa] Service worker registration failed', error);
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

/** Removes every registration and the worker's caches; one that fails does not stop the others. */
async function removeServiceWorker() {
  const registrations = await navigator.serviceWorker.getRegistrations();
  const results = await Promise.allSettled(registrations.map((registration) => registration.unregister()));
  if (typeof caches !== 'undefined') {
    const names = await caches.keys();
    results.push(
      ...(await Promise.allSettled(
        names.filter((name) => name.startsWith(WORKER_CACHE_PREFIX)).map((name) => caches.delete(name)),
      )),
    );
  }
  const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failure) throw failure.reason;
}
