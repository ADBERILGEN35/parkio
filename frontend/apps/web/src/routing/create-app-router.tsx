import { Suspense, createElement, type ReactElement } from 'react';
import {
  Navigate,
  createBrowserRouter,
  createMemoryRouter,
  matchRoutes,
  type IndexRouteObject,
  type NonIndexRouteObject,
  type RouteObject,
} from 'react-router-dom';
import { readSessionHint } from '@/auth/sessionHint';
import { prefetchRouteData } from './route-data-prefetch';
import {
  ROUTE_IDS,
  ROUTE_MANIFEST,
  findRouteManifestEntryByPath,
  getRoutePath,
  type RouteId,
  type RouteManifestEntry,
} from './route-manifest';
import {
  ROUTE_ELEMENT_REGISTRY,
  ROUTE_FALLBACK_REGISTRY,
} from './route-elements';
import { RouteErrorEscalation } from './RuntimeRouteRoot';

export type AppRouter = ReturnType<typeof createBrowserRouter>;
export type AppBrowserRouterOptions = Parameters<
  typeof createBrowserRouter
>[1];
export type AppMemoryRouterOptions = Parameters<
  typeof createMemoryRouter
>[1];

function groupChildrenByParent(): ReadonlyMap<
  RouteId | null,
  readonly RouteManifestEntry[]
> {
  const childrenByParent = new Map<RouteId | null, RouteManifestEntry[]>();

  for (const entry of ROUTE_MANIFEST) {
    const children = childrenByParent.get(entry.parentId) ?? [];
    children.push(entry);
    childrenByParent.set(entry.parentId, children);
  }

  return childrenByParent;
}

function createRouteElement(entry: RouteManifestEntry): ReactElement {
  if (entry.redirect) {
    return (
      <Navigate
        to={getRoutePath(entry.redirect.targetId)}
        replace={entry.redirect.replace}
      />
    );
  }

  const registration = ROUTE_ELEMENT_REGISTRY[entry.componentKey];
  if (entry.load === 'lazy') {
    if (!registration.lazyComponent) {
      throw new Error(
        `Route '${entry.id}' requires a lazy element registration.`,
      );
    }
    const fallback = ROUTE_FALLBACK_REGISTRY[entry.fallback];
    if (!fallback) {
      throw new Error(`Lazy route '${entry.id}' requires a fallback.`);
    }
    return (
      <Suspense fallback={fallback}>
        {createElement(registration.lazyComponent)}
      </Suspense>
    );
  }

  if (!registration.eagerComponent) {
    throw new Error(
      `Route '${entry.id}' requires an eager element registration.`,
    );
  }
  return createElement(registration.eagerComponent);
}

function compileRoute(
  entry: RouteManifestEntry,
  childrenByParent: ReadonlyMap<
    RouteId | null,
    readonly RouteManifestEntry[]
  >,
): RouteObject {
  const element = createRouteElement(entry);

  if (entry.kind === 'index') {
    const route: IndexRouteObject = {
      id: entry.id,
      index: true,
      element,
    };
    return route;
  }

  const childEntries = childrenByParent.get(entry.id) ?? [];
  const children =
    childEntries.length > 0
      ? childEntries.map((child) => compileRoute(child, childrenByParent))
      : undefined;
  const route: NonIndexRouteObject = {
    id: entry.id,
    element,
    children,
  };

  if (entry.kind === 'path') {
    route.path = entry.path;
  }

  return route;
}

export function compileAppRoutes(): RouteObject[] {
  const childrenByParent = groupChildrenByParent();
  return (childrenByParent.get(null) ?? []).map((entry) => ({
    ...compileRoute(entry, childrenByParent),
    errorElement: <RouteErrorEscalation />,
  }));
}

const LAZY_ROUTE_IDS: ReadonlySet<string> = new Set(
  ROUTE_MANIFEST.filter((entry) => entry.load === 'lazy').map((entry) => entry.id),
);

const AUTH_PAGE_KEYS = ROUTE_MANIFEST.filter((entry) => entry.fallback === 'auth').map(
  (entry) => entry.componentKey,
);

/** Loads the sign-in pages. All six at once: they are one file. Resolves also when that failed. */
export async function preloadAuthPages(): Promise<void> {
  await Promise.all(AUTH_PAGE_KEYS.map((key) => ROUTE_ELEMENT_REGISTRY[key].preload?.()));
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const FIRST_PAGE_WAIT_MS = 2_000;

/**
 * What the first render waits for: a sign-in page that shows its content at once would otherwise
 * show a loading state first. That is one that restores no session (the e-mail links open those), and
 * in a browser known to hold none also the other two and every protected address, which leads to the
 * sign-in page; the app root leads to Explore. While a session is restored the visitor sees the
 * loading state anyway, and the restore starts with the render, so nothing waits then. A file that
 * gets no answer is not waited for longer than `FIRST_PAGE_WAIT_MS`: the loading state shows then.
 */
export async function firstPageLoaded(pathname: string): Promise<void> {
  const entry = findRouteManifestEntryByPath(pathname);
  if (!entry || entry.id === ROUTE_IDS.AUTHENTICATED_ENTRY) return;
  const atOnce = entry.bootstrap === 'public-immediate' || readSessionHint() === 'none';
  if (atOnce && (entry.fallback === 'auth' || entry.access === 'protected')) {
    await Promise.race([preloadAuthPages(), delay(FIRST_PAGE_WAIT_MS)]);
  }
}

/** The map library's own file, by the name that vite.config.ts gives it. */
const MAP_LIBRARY = /\/assets\/maplibre-(?!shared-|gl-worker-)[\w-]+\.js$/;

/** Resolves once this page has received the map library; never where the browser cannot tell. */
function mapLibraryArrived(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof PerformanceObserver === 'undefined') return;
    const observer = new PerformanceObserver((list) => {
      if (!list.getEntries().some((entry) => MAP_LIBRARY.test(entry.name))) return;
      observer.disconnect();
      resolve();
    });
    observer.observe({ type: 'resource', buffered: true });
  });
}

/** For a first page without a map, and for a map that is slow to arrive. */
export const AUTH_PAGES_DELAY_MS = 5_000;

/**
 * Loads the sign-in pages once the first page is on screen and its map has had the connection to
 * itself: for a visitor who signs in later, and for a session that ends while there is no connection.
 */
export async function loadAuthPagesLater(): Promise<void> {
  await Promise.race([mapLibraryArrived(), delay(AUTH_PAGES_DELAY_MS)]);
  await preloadAuthPages();
}

/**
 * Starts loading the page modules of the routes that match a path, as the router matches it. With
 * `protectedPages: false` the modules of protected pages are left out and the sign-in pages load
 * instead, where such a visitor is sent; with `pageData: true` the pages' listed queries start too
 * (route-data-prefetch.ts, for a signed-in visitor only).
 */
export function preloadRouteModules(
  routes: RouteObject[],
  pathname: string,
  { protectedPages = true, pageData = false }: { protectedPages?: boolean; pageData?: boolean } = {},
): void {
  for (const { route } of matchRoutes(routes, pathname) ?? []) {
    const entry = route.id && LAZY_ROUTE_IDS.has(route.id)
      ? ROUTE_MANIFEST.find((candidate) => candidate.id === route.id)
      : undefined;
    if (!entry) continue;
    if (entry.fallback === 'auth' || (!protectedPages && entry.access === 'protected')) {
      void preloadAuthPages();
    } else {
      void ROUTE_ELEMENT_REGISTRY[entry.componentKey].preload?.();
      if (pageData) prefetchRouteData(entry.componentKey);
    }
  }
}

let intentRoutes: RouteObject[] = [];

/**
 * A pressed or focused link starts loading its page, so the module is often there by the time the
 * click navigates, and the page's queries (E2E-WE-04). The queries are left out for a press that
 * opens another tab or window (another button, a modifier key, `target="_blank"`), whose app has a
 * cache of its own, and for the focus that such a press gives the link (Chromium and Firefox focus a
 * pressed link), also when the link gets it again as the visitor comes back to this tab; also for a
 * link to the page already open (the skip link). One pair of listeners per document, reading the
 * newest router's routes.
 */
function preloadOnLinkIntent(routes: RouteObject[]): void {
  const listening = intentRoutes.length > 0;
  intentRoutes = routes;
  if (listening) return;
  // The link of the last press that opens another tab or window, until the next press or a focus on
  // another element: the focus that link gets meanwhile is still that press's.
  let pressedElsewhere: Element | null = null;
  const onIntent = (event: Event) => {
    const found = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const link = found instanceof HTMLAnchorElement && found.origin === window.location.origin ? found : null;
    const elsewhere =
      link !== null &&
      (link.target === '_blank' ||
        (event instanceof MouseEvent &&
          (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)));
    const focusOfThatPress = event.type === 'focusin' && link !== null && link === pressedElsewhere;
    if (event.type === 'pointerdown') pressedElsewhere = elsewhere ? link : null;
    else if (!focusOfThatPress) pressedElsewhere = null;
    if (link) {
      const pageData = !elsewhere && !focusOfThatPress && link.pathname !== window.location.pathname;
      preloadRouteModules(intentRoutes, link.pathname, { pageData });
    }
  };
  document.addEventListener('pointerdown', onIntent, { capture: true, passive: true });
  document.addEventListener('focusin', onIntent, { capture: true });
}

export function createAppRouter(
  options?: AppBrowserRouterOptions,
): AppRouter {
  const routes = compileAppRoutes();
  // The page module loads alongside the session restore instead of after it. A protected page's
  // module waits unless this browser is known to hold a session: without one, the restore sends the
  // visitor on to the sign-in page and the module would be downloaded for nothing (WX-29). A browser
  // that holds a session but has no hint yet loads the page after the restore instead.
  preloadRouteModules(routes, window.location.pathname, {
    protectedPages: readSessionHint() === 'session',
  });
  preloadOnLinkIntent(routes);
  return createBrowserRouter(routes, options);
}

export function createMemoryAppRouter(
  options?: AppMemoryRouterOptions,
): AppRouter {
  return createMemoryRouter(compileAppRoutes(), options);
}
