import i18n from '@/i18n';
import { failedFileState, isChunkLoadError } from '@/lib/chunkReload';
import { showErrorWithReload } from '@/lib/toast';
import { reportFrontendError } from '@/observability/errorReporting';

/**
 * The load of a file the app fetches on first use (WX-28), with what the user needs when it fails.
 *
 * - Every failure is reported.
 * - A failed request (no network, a 5xx) is passed on as it is: the caller says what did not
 *   happen, and the next call asks for the file again.
 * - A file gone from the server cannot come back that way: a release replaced it since the page
 *   loaded, and the server and the service worker keep only the new files. The page then also
 *   offers the reload, as it does for English (VWC-01). So does a failure whose file the browser
 *   does not name (WebKit), which may be one. The reload is never done by itself: the page may hold
 *   what the user typed, such as a report not sent yet.
 */
export async function offerReloadWhenGone<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error: unknown) {
    const chunkError = isChunkLoadError(error);
    reportFrontendError(error, { source: 'sdk.on-demand-load', chunkError });
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (chunkError && !offline && (await failedFileState(error)) !== 'failed') {
      showErrorWithReload(i18n.t('common:appUpdate.newVersion'), i18n.t('common:appUpdate.reload'));
    }
    throw error;
  }
}
