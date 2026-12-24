import type { HtmlTagDescriptor, Plugin } from 'vite';
// By path: Node runs this file as part of vite.config.ts and does not load the package's TypeScript.
import { DEFAULT_MAP_CENTER } from '../../../packages/geo/src/mapConstants';
import { PUBLIC_EXPLORE_LIMIT, PUBLIC_EXPLORE_RADIUS_METERS } from '../src/lib/publicExploreScope';

/**
 * The address of the first list of car parks on Explore. Every visit starts with this one, whatever the
 * page's own address says: the map opens on the same place.
 */
export function exploreListAddress(apiBaseUrl: string): string {
  const scope = new URLSearchParams({
    lat: String(DEFAULT_MAP_CENTER.lat),
    lng: String(DEFAULT_MAP_CENTER.lng),
    radiusMeters: String(PUBLIC_EXPLORE_RADIUS_METERS),
    limit: String(PUBLIC_EXPLORE_LIMIT),
  });
  return `${apiBaseUrl.trim().replace(/\/+$/, '')}/public/explore/facilities?${scope}`;
}

/** The preload link of that list; none in a build without public Explore or without an API address. */
function exploreListPreload(env: Readonly<Record<string, unknown>>): HtmlTagDescriptor[] {
  const apiBaseUrl = env.VITE_API_BASE_URL;
  if (env.VITE_PUBLIC_EXPLORE_ENABLED !== 'true' || typeof apiBaseUrl !== 'string' || !apiBaseUrl.trim()) return [];
  return [
    {
      tag: 'link',
      // No `crossorigin`: a release asks its own origin. With it Safari would send an `Origin` header, which
      // the page's own request does not have, and ask again, because the gateway's answers vary by that
      // header. As it is, the page takes the answer from the browser's cache, where a list may stay for 30
      // seconds; that Chromium then notes in its console that the preload "is not used" is expected.
      attrs: { rel: 'preload', as: 'fetch', href: exploreListAddress(apiBaseUrl) },
      injectTo: 'head-prepend',
    },
  ];
}

/**
 * Lets the browser ask for the first list of car parks beside the scripts of the Explore page. The page
 * itself can ask only when they have all arrived and run, a second or more later on a phone.
 */
export function exploreListPlugin(): Plugin {
  let env: Readonly<Record<string, unknown>> = {};
  return {
    name: 'parkio-explore-list',
    apply: 'build',
    configResolved(config) {
      env = config.env;
    },
    transformIndexHtml(_html, { path }) {
      return path === '/explore/index.html' ? exploreListPreload(env) : [];
    },
  };
}
