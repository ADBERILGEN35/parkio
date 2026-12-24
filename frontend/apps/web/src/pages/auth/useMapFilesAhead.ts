import { useEffect } from 'react';

/** What a browser without an idle callback waits instead (Safari). */
const IDLE_FALLBACK_MS = 2_000;

/**
 * Fetches the files of the map page while the visitor fills in the form (PF-8), so that they come from
 * the browser's cache after the sign-in. The build writes links to them into the page, in a template
 * where nothing asks for them (mapFilesTemplate in vite-plugins/bootAssets.ts).
 *
 * The files are fetched and not imported. A connection that drops here must not cost the visitor the
 * map: Chromium remembers a failed `import()` for as long as the page lives. And no code of the map
 * page runs, so none of its requests goes out before the visitor is signed in.
 */
export function useMapFilesAhead(wanted: boolean): void {
  useEffect(() => {
    if (!wanted || navigator.connection?.saveData) return undefined;
    if (typeof window.requestIdleCallback !== 'function') {
      const timer = window.setTimeout(fetchMapFiles, IDLE_FALLBACK_MS);
      return () => window.clearTimeout(timer);
    }
    const idle = window.requestIdleCallback(fetchMapFiles);
    return () => window.cancelIdleCallback(idle);
  }, [wanted]);
}

function fetchMapFiles(): void {
  const template = document.querySelector<HTMLTemplateElement>('#parkio-map-files');
  for (const named of template?.content.children ?? []) {
    const link = named.cloneNode() as HTMLLinkElement;
    // Safari does nothing for `prefetch`.
    if (!link.relList.supports('prefetch')) link.rel = 'preload';
    // Vite asks for no file that a link of the page names already, so none stays once it has its answer.
    link.onload = link.onerror = () => link.remove();
    document.head.append(link);
  }
}
