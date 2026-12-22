import { failedFileUrl } from './chunkReload';

type ImportAddress<T> = (address: string) => Promise<T>;

const importFile = (address: string) => import(/* @vite-ignore */ address);

let requests = 0;

/** Asks for a file under an address that this page has not used yet. */
function importAnew<T>(file: string, importAddress: ImportAddress<T>): Promise<T> {
  requests += 1;
  return importAddress(`${file}?again=${requests}`);
}

/**
 * Imports a file of the app, and asks once more under a new address when that fails. Chromium
 * remembers a failed import for the life of the page: the same address fails again without a
 * request, so a retry of `load` alone never works there. An error that names no file (WebKit) is
 * passed on. So is the first failure when the second request fails too: the file is gone, the
 * connection is, or a file that this one imports has failed, and then only a reload helps.
 *
 * The answer to the new address is the built file itself, so what `load` gives has to be named as
 * the file's own exports are ({@link importNamed} where that is not sure).
 */
export async function importAgain<T>(
  load: () => Promise<T>,
  importAddress: ImportAddress<T> = importFile,
): Promise<T> {
  try {
    return await load();
  } catch (error: unknown) {
    const file = failedFileUrl(error);
    if (!file?.endsWith('.js')) throw error;
    return importAnew(file, importAddress).catch(() => {
      throw error;
    });
  }
}

/**
 * {@link importAgain} for one export of a file. When other files import from a page's file too, the
 * build gives all its exports short names, and one of them holds the page's own under the names they
 * have in the source. A file without the export counts as failed: the first failure is passed on.
 */
export function importNamed<N extends string, T>(
  load: () => Promise<Readonly<Record<N, T>>>,
  name: N,
  importAddress: ImportAddress<object> = importFile,
): Promise<T> {
  return importAgain(
    async () => (await load())[name],
    async (address) => {
      const file = await importAddress(address);
      const holder = [file, ...Object.values(file)].find((part) => Object(part)[name]);
      return holder[name];
    },
  );
}

/**
 * {@link importAgain} for a file whose request may get no answer: after `patienceMs` the file is
 * asked for under a new address as well, and the first answer counts. An import of the same address
 * would only wait for the request that is still under way.
 */
export function importUnlessStuck<T>(
  load: () => Promise<T>,
  file: string,
  patienceMs: number,
  importAddress: ImportAddress<T> = importFile,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let waiting = 1;
    const failed = (error: unknown) => {
      waiting -= 1;
      if (waiting === 0) reject(error);
    };
    const patience = setTimeout(() => {
      waiting += 1;
      importAnew(file, importAddress).then(resolve, failed);
    }, patienceMs);
    importAgain(load, importAddress)
      .then(resolve, failed)
      .finally(() => clearTimeout(patience));
  });
}
