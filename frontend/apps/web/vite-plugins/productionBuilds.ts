import { existsSync } from 'node:fs';
import type { Plugin } from 'vite';

/**
 * Two library choices for the production build only; dev server and unit tests keep the
 * libraries as they are.
 *
 * - react-router 7 publishes its production build (`dist/production`) next to the development one,
 *   but its package exports name only `dist/development`. The two differ in one constant,
 *   `ENABLE_DEV_WARNINGS`; the production files let the minifier drop the development warnings.
 * - axios picks the first available adapter of `['xhr', 'http', 'fetch']`. Every browser has
 *   XMLHttpRequest, so the fetch adapter is never chosen, yet `lib/adapters/adapters.js` imports it
 *   with its stream helpers. In the build that import gets a module reporting the fetch adapter as
 *   unavailable: an explicit `adapter: 'fetch'` would fail with axios's own "not available" error.
 *   Nothing in this app or the shared packages asks for it.
 */
export const AXIOS_FETCH_ADAPTER_OFF = '\0parkio:axios-fetch-adapter-off';

/** What the stub exports: the names `adapters.js` reads from the fetch adapter module. */
export const AXIOS_FETCH_ADAPTER_EXPORTS = ['getFetch', 'isFetchAdapter', 'default'] as const;

const AXIOS_ADAPTERS = /[\\/]axios[\\/]lib[\\/]adapters[\\/]adapters\.js$/;
const ROUTER_DEVELOPMENT = /([\\/]react-router[\\/]dist[\\/])development([\\/])/;

/** The production file for a resolved react-router development file, if it exists. */
export function routerProductionFile(resolvedId: string, exists: (file: string) => boolean = existsSync) {
  if (!ROUTER_DEVELOPMENT.test(resolvedId)) return null;
  const production = resolvedId.replace(ROUTER_DEVELOPMENT, '$1production$2');
  return exists(production) ? production : null;
}

export function isAxiosFetchAdapterImport(source: string, importer: string | undefined) {
  return source === './fetch.js' && importer !== undefined && AXIOS_ADAPTERS.test(importer);
}

export function productionBuildsPlugin(): Plugin {
  return {
    name: 'parkio-production-builds',
    apply: 'build',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (isAxiosFetchAdapterImport(source, importer)) return AXIOS_FETCH_ADAPTER_OFF;
      if (source !== 'react-router' && source !== 'react-router/dom') return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const production = routerProductionFile(resolved.id);
      return production ? { ...resolved, id: production } : resolved;
    },
    load(id) {
      if (id !== AXIOS_FETCH_ADAPTER_OFF) return null;
      return [
        'export const getFetch = () => false;',
        'export const isFetchAdapter = () => false;',
        'export default false;',
      ].join('\n');
    },
  };
}
