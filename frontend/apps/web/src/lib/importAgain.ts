import { failedFileUrl } from './chunkReload';

let requests = 0;

/**
 * Imports a file of the app, and asks once more under a new address when that fails. Chromium
 * remembers a failed import for the life of the page: the same address fails again without a
 * request, so a retry of `load` alone never works there. An error that names no file (WebKit) is
 * passed on. So is the first failure when the second request fails too: the file is gone, the
 * connection is, or a file that this one imports has failed, and then only a reload helps.
 *
 * The answer to the new address is the built file itself, so what `load` gives has to be named as
 * the file's own exports are.
 */
export async function importAgain<T>(
  load: () => Promise<T>,
  importAddress: (address: string) => Promise<T> = (address) => import(/* @vite-ignore */ address),
): Promise<T> {
  try {
    return await load();
  } catch (error: unknown) {
    const file = failedFileUrl(error);
    if (!file?.endsWith('.js')) throw error;
    requests += 1;
    return importAddress(`${file}?again=${requests}`).catch(() => {
      throw error;
    });
  }
}
