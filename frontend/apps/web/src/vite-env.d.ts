/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL: string;
  readonly VITE_APP_ENV?: 'development' | 'test' | 'hosted-beta' | 'invite-production' | 'production';
  /** MapTiler API key — enables vector tiles. Absent ⇒ OSM raster fallback. */
  readonly VITE_MAPTILER_KEY?: string;
  /** MapTiler vector style id (default `streets-v2`). Prepared for style switching. */
  readonly VITE_MAPTILER_STYLE?: string;
  /** Raster fallback tile URL template (used only when no MapTiler key is set). */
  readonly VITE_MAP_TILE_URL?: string;
  /** Raster fallback attribution HTML (used only when no MapTiler key is set). */
  readonly VITE_MAP_TILE_ATTRIBUTION?: string;
  readonly VITE_FRONTEND_ERROR_REPORTING?: 'disabled' | 'console';
  readonly VITE_SMART_RETURN_ENABLED?: 'true' | 'false';
  /** WEB-MUNI-01 client flag (`WEB_MUNICIPAL_DISCOVERY_ENABLED`). Default off. */
  readonly VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED?: 'true' | 'false';
  /** WP-SPA-08 web Smart Parking Assistant. Explicit `'true'` only; default off. */
  readonly VITE_SMART_PARKING_ASSISTANT_ENABLED?: 'true' | 'false';
  /** D-F2 service worker: `on` in the web image (Dockerfile); unset means `off` (src/pwa/registerServiceWorker.ts). */
  readonly VITE_SERVICE_WORKER_MODE?: 'on' | 'off' | 'unregister';
}

/** The address of a file that the app also loads with `import()` (vite-plugins/fileAddress.ts). */
declare module '*?address' {
  const address: string;
  export default address;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** What the browser says about the visitor's connection. Chromium does; Safari and Firefox say nothing. */
interface Navigator {
  readonly connection?: { readonly saveData?: boolean; readonly effectiveType?: string };
}
