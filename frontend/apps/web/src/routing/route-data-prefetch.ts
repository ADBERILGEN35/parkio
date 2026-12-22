import type { QueryClient } from '@tanstack/react-query';
import type { ParkioSdk } from '@/app/sdk';
import { ROUTE_COMPONENT_KEYS, type RouteComponentKey } from './route-manifest';

/** What a page's queries need, from the running app (RuntimeRouteRoot sets it). */
export interface RouteDataContext {
  readonly queryClient: QueryClient;
  readonly sdk: ParkioSdk;
  /** Whether the visitor has a session that the page's own queries would be sent with. */
  readonly signedIn: () => boolean;
}

/** Starts a page's queries once their options module is loaded; `usable` says whether it still may. */
type PrefetchPageData = (context: RouteDataContext, usable: () => boolean) => Promise<unknown>;

/**
 * E2E-WE-04: the queries a page starts when it renders, started instead when the visitor presses or
 * focuses a link to it, next to the page module (create-app-router.tsx). A page whose module had
 * not arrived used to commit its fallback first, and React holds the page back about 300 ms after a
 * fallback, so its requests started that late; now they are on their way before the click.
 *
 * Each entry uses the page's own query options, so the page finds the answer (or the request in
 * flight) in the cache. They come with import(), so this module adds none of them to the start-up
 * files: `me` and `notifications` are start-up modules anyway (the locale bootstrap, the shell's
 * unread badge), and `parking` stays a chunk of its own until a page or a press needs it. Only
 * pages whose queries need nothing but the session are listed (no position, no id from the
 * address).
 */
const PAGE_DATA: Readonly<Partial<Record<RouteComponentKey, PrefetchPageData>>> = {
  [ROUTE_COMPONENT_KEYS.PROFILE_PAGE]: ({ queryClient, sdk }, usable) =>
    import('@/data/query-options/me').then(({ myProfileQueryOptions, myStatsQueryOptions }) =>
      usable()
        ? Promise.all([
            queryClient.prefetchQuery(myProfileQueryOptions(sdk)),
            queryClient.prefetchQuery(myStatsQueryOptions(sdk)),
          ])
        : undefined,
    ),
  [ROUTE_COMPONENT_KEYS.NOTIFICATIONS_PAGE]: ({ queryClient, sdk }, usable) =>
    import('@/data/query-options/notifications').then(({ myNotificationsQueryOptions }) =>
      usable() ? queryClient.prefetchInfiniteQuery(myNotificationsQueryOptions(sdk)) : undefined,
    ),
  [ROUTE_COMPONENT_KEYS.MY_SPOTS_PAGE]: ({ queryClient, sdk }, usable) =>
    import('@/data/query-options/parking').then(({ mySpotsQueryOptions }) =>
      usable() ? queryClient.prefetchQuery(mySpotsQueryOptions(sdk)) : undefined,
    ),
};

let current: RouteDataContext | null = null;

/** Sets the context; the returned function clears it again, unless another one was set since. */
export function setRouteDataContext(context: RouteDataContext): () => void {
  current = context;
  return () => {
    if (current === context) current = null;
  };
}

/**
 * Starts the listed queries of a page for a signed-in visitor. A query with fresh data is not asked
 * again (the client's stale time). The session is checked again once the options module has
 * arrived: a sign-out, a refused refresh or an account switch during that download, or an app that
 * stopped, sends nothing. A failure is left to the page, which asks again when it renders.
 */
export function prefetchRouteData(componentKey: RouteComponentKey): void {
  const context = current;
  const prefetch = PAGE_DATA[componentKey];
  if (!context || !prefetch || !context.signedIn()) return;
  prefetch(context, () => current === context && context.signedIn()).catch(() => undefined);
}
