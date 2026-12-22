import i18n from 'i18next';
import { failedFileState, isChunkLoadError } from '@/lib/chunkReload';
import { showErrorWithReload } from '@/lib/toast';
import { reportFrontendError } from '@/observability/errorReporting';

/** Per failure, whether the server said that the file is gone; kept so that the caller's message fits the offer. */
const goneFiles = new WeakMap<Error, Promise<boolean>>();

/**
 * The load of a file the app fetches on first use (WX-28), with what the user needs when it fails.
 *
 * - Every failure is reported, and the call fails at once: the caller says what did not happen.
 * - A failed request (no network, a 5xx) needs nothing more: the next call asks for the file again.
 * - A file gone from the server cannot come back that way: a release replaced it since the page
 *   loaded, and the server and the service worker keep only the new files. Once the server has said
 *   so, the page offers the reload, as it does for English (VWC-01). WebKit names no file in its
 *   error, so whether it is gone is unknown: the reload is offered there too, in words that claim no
 *   new version. The reload is never done by itself: the page may hold what the user typed, such as
 *   a report not sent yet.
 */
export async function offerReloadWhenGone<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error: unknown) {
    const chunkError = isChunkLoadError(error);
    reportFrontendError(error, { source: 'sdk.on-demand-load', chunkError });
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (chunkError && !offline) {
      const gone = offerReloadUnlessFailedRequest(error);
      if (error instanceof Error) goneFiles.set(error, gone);
    }
    throw error;
  }
}

/**
 * Whether the reload was offered for a new version after this failure of an `offerReloadWhenGone`
 * load. A caller that would ask the user to try again says nothing then: that cannot help.
 */
export async function newVersionOffered(error: unknown): Promise<boolean> {
  return error instanceof Error && ((await goneFiles.get(error)) ?? false);
}

/** Asks the server about the failed file (up to 3 s), and offers the reload unless it is there. Answers whether it is gone. */
async function offerReloadUnlessFailedRequest(error: unknown): Promise<boolean> {
  const state = await failedFileState(error);
  if (state === 'failed') return false;
  const gone = state === 'gone';
  showErrorWithReload(
    i18n.t(gone ? 'common:appUpdate.newVersion' : 'common:appUpdate.notLoaded'),
    i18n.t('common:appUpdate.reload'),
  );
  return gone;
}
