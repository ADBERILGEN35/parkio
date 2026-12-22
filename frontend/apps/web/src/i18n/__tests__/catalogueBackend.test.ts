import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import enCommon from '../locales/en/common.json';
import trAdmin from '../locales/tr/admin.json';
import enModeration from '../locales/en/moderation.json';

const CHUNK_ERROR = 'Failed to fetch dynamically imported module: /assets/en-old.js';
const TURKISH_NOTICE = /İngilizce dil dosyası yüklenemedi/;
const NEW_VERSION_NOTICE = /yeni bir sürümü var/;

function read(language: string, namespace: string): Promise<unknown> {
  return import('../catalogueBackend').then(
    ({ catalogueBackend }) =>
      new Promise((resolve, reject) => {
        catalogueBackend.read(language, namespace, (error, data) =>
          error ? reject(error) : resolve(data),
        );
      }),
  );
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * Vitest wraps an error thrown by a mock factory and keeps the browser's error as its `cause`; the
 * chunk-error check sees the browser's error here as it would in the browser.
 */
function unwrapMockedImportErrors() {
  vi.doMock('@/lib/chunkReload', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/lib/chunkReload')>();
    return {
      ...original,
      isChunkLoadError: (error: unknown) =>
        original.isChunkLoadError(error instanceof Error && error.cause ? error.cause : error),
    };
  });
}

type Outcome = 'fail' | 'chunk' | 'ok' | 'unnamed' | 'unanswered';
const never = () => new Promise<Outcome>(() => {});
type EnglishFile = () => Promise<Outcome> | Outcome;

/**
 * A new start of i18next (re-initialised), a fresh locale store and an English catalogue file whose behaviour the test decides per
 * attempt: `fail` is a failed request (offline, or online with the server not answering: the check
 * of the file gets no answer either), `chunk` the file of an old release that no longer exists (the
 * check of the file gets a 404), `ok` the real file, `unnamed` WebKit's import error that names no
 * file, `unanswered` a failed file whose check never answers. `served` says whether the server has
 * the file by the time it is asked for under a new address.
 */
async function freshApp(englishFile: EnglishFile, served: () => boolean = () => false) {
  vi.resetModules();
  const toastError = vi.fn();
  vi.doMock('sonner', () => ({ toast: { error: toastError } }));
  unwrapMockedImportErrors();
  let attempts = 0;
  let lastOutcome: Outcome = 'ok';
  const newAddresses: string[] = [];
  vi.doMock('@/lib/importAgain', async (importOriginal) => {
    const { importAgain, importUnlessStuck } = await importOriginal<typeof import('@/lib/importAgain')>();
    const askAgain = async (address: string) => {
      newAddresses.push(address);
      if (!served()) throw new TypeError(CHUNK_ERROR);
      return vi.importActual('../catalogues/en');
    };
    return {
      importAgain: (load: () => Promise<unknown>) => importAgain(load, askAgain),
      importUnlessStuck: (load: () => Promise<unknown>, file: string, patienceMs: number) =>
        importUnlessStuck(load, file, patienceMs, askAgain),
    };
  });
  const fileChecks: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    fileChecks.push(`${init?.method} ${String(input)} ${init?.cache}`);
    if (lastOutcome === 'chunk') return new Response(null, { status: 404 });
    if (lastOutcome === 'unanswered') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    }
    throw new TypeError('Failed to fetch');
  });
  vi.doMock('../catalogues/en', async (importOriginal) => {
    attempts += 1;
    lastOutcome = await englishFile();
    if (lastOutcome === 'unnamed') throw new TypeError('Importing a module script failed.');
    if (lastOutcome !== 'ok') throw new TypeError(CHUNK_ERROR);
    return importOriginal();
  });
  const { initI18n } = await import('@/i18n');
  const { useLocaleStore } = await import('@/i18n/localeStore');
  const i18n = (await import('i18next')).default;
  return { initI18n, useLocaleStore, i18n, toastError, attempts: () => attempts, fileChecks, newAddresses };
}

let online = true;
let reload: ReturnType<typeof vi.fn>;
const originalLocation = window.location;

beforeEach(() => {
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  reload = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, reload },
  });
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.doUnmock('sonner');
  vi.doUnmock('@/lib/chunkReload');
  vi.doUnmock('@/lib/importAgain');
  vi.doUnmock('../catalogues/en');
  vi.doUnmock('../catalogues/staff');
  vi.resetModules();
  sessionStorage.clear();
  localStorage.clear();
});

describe('catalogue backend', () => {
  it('reads the English and the staff catalogues that are not in the start-up files', async () => {
    await expect(read('en', 'common')).resolves.toEqual(enCommon);
    await expect(read('tr', 'admin')).resolves.toEqual(trAdmin);
    await expect(read('en', 'moderation')).resolves.toEqual(enModeration);
  });

  it('gives nothing for Turkish, which is bundled, and for a language Parkio does not offer', async () => {
    await expect(read('tr', 'common')).resolves.toEqual({});
    await expect(read('de', 'common')).resolves.toEqual({});
  });
});

describe('English that cannot be loaded', () => {
  it('starts in Turkish when offline, says so, and fetches English again when it is chosen again', async () => {
    online = false;
    const app = await freshApp(() => (online ? 'ok' : 'fail'));

    await app.initI18n('en');

    expect(app.i18n.language).toBe('tr');
    expect(app.i18n.t('common:actions.cancel')).toBe('İptal');
    expect(document.documentElement.lang).toBe('tr');
    // The store and the language control show what is displayed, not the failed choice.
    expect(app.useLocaleStore.getState().locale).toBe('tr');
    expect(app.toastError).toHaveBeenCalledWith(expect.stringMatching(TURKISH_NOTICE), expect.anything());
    expect(reload).not.toHaveBeenCalled();

    online = true;
    app.useLocaleStore.getState().setLocale('en');
    await vi.waitFor(() => expect(app.i18n.language).toBe('en'));

    expect(app.attempts()).toBe(2);
    expect(app.i18n.t('common:actions.cancel')).toBe('Cancel');
    expect(document.documentElement.lang).toBe('en');
    expect(app.useLocaleStore.getState().locale).toBe('en');
  });

  it('goes back to Turkish when a switch to English fails, and the next switch fetches again', async () => {
    let next: 'fail' | 'ok' = 'fail';
    const app = await freshApp(() => next);
    await app.initI18n('tr');
    online = false;

    app.useLocaleStore.getState().setLocale('en');
    await vi.waitFor(() => expect(app.toastError).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(app.useLocaleStore.getState().locale).toBe('tr'));
    expect(app.i18n.language).toBe('tr');
    expect(document.documentElement.lang).toBe('tr');
    // The choice itself is kept: the next visit tries English again.
    expect(localStorage.getItem('parkio.locale')).toBe('en');

    online = true;
    next = 'ok';
    app.useLocaleStore.getState().setLocale('en');
    await vi.waitFor(() => expect(app.i18n.language).toBe('en'));
    expect(app.attempts()).toBe(2);
    expect(app.useLocaleStore.getState().locale).toBe('en');
  });

  it('does not reload on a failed request while online at a switch, says so and fetches again (VWC-01)', async () => {
    let next: 'fail' | 'ok' = 'fail';
    const app = await freshApp(() => next);
    await app.initI18n('tr');

    app.useLocaleStore.getState().setLocale('en');
    await vi.waitFor(() => expect(app.toastError).toHaveBeenCalledTimes(1));
    expect(app.toastError).toHaveBeenCalledWith(expect.stringMatching(TURKISH_NOTICE), expect.anything());
    // The file was asked for past every cache, got no answer: a failed request, not a new release.
    expect(app.fileChecks).toEqual(['HEAD /assets/en-old.js no-store']);
    expect(reload).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(app.useLocaleStore.getState().locale).toBe('tr'));
    expect(app.i18n.language).toBe('tr');

    next = 'ok';
    app.useLocaleStore.getState().setLocale('en');
    await vi.waitFor(() => expect(app.i18n.language).toBe('en'));
    expect(reload).not.toHaveBeenCalled();
  });

  it('gets English at the next switch where a failed file never loads again from its own address', async () => {
    let served = false;
    // Chromium: the address that failed once fails for the life of the page.
    const app = await freshApp(() => 'fail', () => served);
    await app.initI18n('tr');
    app.useLocaleStore.getState().setLocale('en');
    await vi.waitFor(() => expect(app.toastError).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(app.useLocaleStore.getState().locale).toBe('tr'));

    served = true;
    app.useLocaleStore.getState().setLocale('en');
    await vi.waitFor(() => expect(app.i18n.language).toBe('en'));
    expect(app.i18n.t('common:actions.cancel')).toBe('Cancel');
    expect(app.toastError).toHaveBeenCalledTimes(1);

    const [first, second] = app.newAddresses;
    expect(first).toMatch(/^\/assets\/en-old\.js\?again=\d+$/);
    expect(second).toMatch(/^\/assets\/en-old\.js\?again=\d+$/);
    expect(second).not.toBe(first);
  });

  it('asks again under a new address when the request gets no answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const app = await freshApp(never, () => true);

    const started = app.initI18n('en');
    await vi.advanceTimersByTimeAsync(3_999);
    expect(app.newAddresses).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await started;

    expect(app.newAddresses).toEqual([expect.stringMatching(/\/en\.ts\?again=\d+$/)]);
    expect(app.i18n.language).toBe('en');
    expect(app.i18n.t('common:actions.cancel')).toBe('Cancel');
    expect(app.toastError).not.toHaveBeenCalled();
  });

  it('asks at once when English is chosen again after a request that got no answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let served = false;
    const app = await freshApp(never, () => served);
    await app.initI18n('tr');
    app.useLocaleStore.getState().setLocale('en');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(app.toastError).toHaveBeenCalledTimes(1);
    expect(app.useLocaleStore.getState().locale).toBe('tr');

    served = true;
    app.useLocaleStore.getState().setLocale('en');
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(app.i18n.language).toBe('en'));
    expect(app.newAddresses).toHaveLength(2);
    expect(app.toastError).toHaveBeenCalledTimes(1);
  });

  it('offers the reload, never does it, when the file is gone at a switch (VWC-01)', async () => {
    const app = await freshApp(() => 'chunk');
    await app.initI18n('tr');

    app.useLocaleStore.getState().setLocale('en');
    await vi.waitFor(() => expect(app.toastError).toHaveBeenCalledTimes(1));
    expect(reload).not.toHaveBeenCalled();
    expect(app.i18n.language).toBe('tr');
    await vi.waitFor(() => expect(app.useLocaleStore.getState().locale).toBe('tr'));

    const [message, options] = app.toastError.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(message).toMatch(NEW_VERSION_NOTICE);
    expect(options.action.label).toBe('Yenile');
    options.action.onClick();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('offers the reload when the browser names no file, and does not reload by itself', async () => {
    const app = await freshApp(() => 'unnamed');
    await app.initI18n('tr');

    app.useLocaleStore.getState().setLocale('en');
    await vi.waitFor(() => expect(app.toastError).toHaveBeenCalledTimes(1));
    // Nothing to ask the server about: no check, no reload, but the user can choose it.
    expect(app.fileChecks).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
    const [message, options] = app.toastError.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(message).toMatch(TURKISH_NOTICE);
    expect(options.action.label).toBe('Yenile');
    options.action.onClick();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('gives up the check of a failed file after a few seconds and counts it as failed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const app = await freshApp(() => 'unanswered');

    const started = app.initI18n('en');
    await vi.advanceTimersByTimeAsync(3_000);
    await started;

    expect(app.fileChecks).toHaveLength(1);
    expect(app.i18n.language).toBe('tr');
    expect(reload).not.toHaveBeenCalled();
    expect(app.toastError).toHaveBeenCalledWith(expect.stringMatching(TURKISH_NOTICE), { id: 'language-unavailable' });
  });

  it('reloads once at start-up when the file is gone, and does not reload in a loop', async () => {
    const first = await freshApp(() => 'chunk');
    await first.initI18n('en');
    expect(reload).toHaveBeenCalledTimes(1);
    // A reload replaces the page: no notice for it.
    expect(first.toastError).not.toHaveBeenCalled();

    // After the reload the file is still gone: the page starts in Turkish and offers the reload.
    const second = await freshApp(() => 'chunk');
    await second.initI18n('en');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(second.i18n.language).toBe('tr');
    expect(second.toastError).toHaveBeenCalledWith(expect.stringMatching(NEW_VERSION_NOTICE), expect.anything());
  });

  it('does not wait for a file that never arrives, and ignores it when it arrives late', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const late = deferred();
    const app = await freshApp(async () => {
      await late.promise;
      return 'ok' as const;
    });

    const started = app.initI18n('en');
    await vi.advanceTimersByTimeAsync(6_000);
    await started;

    expect(app.i18n.language).toBe('tr');
    expect(app.useLocaleStore.getState().locale).toBe('tr');
    expect(app.toastError).toHaveBeenCalledTimes(1);

    late.resolve();
    await vi.advanceTimersByTimeAsync(10);
    // Not half-applied: no English namespace was added, and the page did not switch on its own.
    expect(app.i18n.hasResourceBundle('en', 'common')).toBe(false);
    expect(app.i18n.language).toBe('tr');
  });
});

describe('staff catalogues', () => {
  it('fail a staff page that cannot fetch them, and are fetched and added the next time', async () => {
    vi.resetModules();
    let attempts = 0;
    vi.doMock('../catalogues/staff', async (importOriginal) => {
      attempts += 1;
      if (attempts === 1) throw new TypeError(CHUNK_ERROR);
      return importOriginal();
    });
    const { initI18n } = await import('@/i18n');
    const { loadStaffCatalogues } = await import('../catalogueBackend');
    const i18n = (await import('i18next')).default;
    await initI18n('tr');

    // The route then fails like a missing page module (error boundary: guarded reload or screen).
    const failure = await loadStaffCatalogues().then(
      () => null,
      (error: unknown) => error as Error,
    );
    expect(String(failure?.cause ?? failure)).toContain(CHUNK_ERROR);
    expect(i18n.hasResourceBundle('tr', 'admin')).toBe(false);

    await expect(loadStaffCatalogues()).resolves.toBeUndefined();
    expect(attempts).toBe(2);
    expect(i18n.getResourceBundle('tr', 'admin')).toEqual(trAdmin);
    expect(i18n.getResourceBundle('en', 'moderation')).toEqual(enModeration);
  });

  it('are fetched under a new address where a failed file never loads again from its own', async () => {
    vi.resetModules();
    vi.doMock('../catalogues/staff', () => {
      throw new TypeError(CHUNK_ERROR.replace('en-old', 'staff-old'));
    });
    const addresses: string[] = [];
    vi.doMock('@/lib/importAgain', async (importOriginal) => {
      const original = await importOriginal<typeof import('@/lib/importAgain')>();
      return {
        ...original,
        importAgain: (load: () => Promise<unknown>) =>
          original.importAgain(load, async (address) => {
            addresses.push(address);
            return vi.importActual('../catalogues/staff');
          }),
      };
    });
    const { initI18n } = await import('@/i18n');
    const { loadStaffCatalogues } = await import('../catalogueBackend');
    const i18n = (await import('i18next')).default;
    await initI18n('tr');

    await loadStaffCatalogues();

    expect(addresses).toEqual([expect.stringMatching(/^\/assets\/staff-old\.js\?again=\d+$/)]);
    expect(i18n.getResourceBundle('tr', 'admin')).toEqual(trAdmin);
  });

  it('fail a staff page whose file does not arrive in time', async () => {
    vi.resetModules();
    const never = deferred();
    vi.doMock('../catalogues/staff', async (importOriginal) => {
      await never.promise;
      return importOriginal();
    });
    const { initI18n } = await import('@/i18n');
    const { loadStaffCatalogues, CatalogueTimeoutError } = await import('../catalogueBackend');
    // A new start of i18next, without the staff catalogues the test setup added.
    await initI18n('tr');

    await expect(loadStaffCatalogues(20)).rejects.toBeInstanceOf(CatalogueTimeoutError);
  });
});
