import i18n, { type BackendModule, type ResourceKey } from 'i18next';
import { claimChunkReload, isChunkLoadError } from '@/lib/chunkReload';
import { STAFF_NAMESPACES } from './config';

type Catalogues = Readonly<Record<string, ResourceKey>>;
type StaffCatalogues = Readonly<Record<string, Catalogues>>;

/**
 * How long a catalogue file may take. An English first visit renders nothing until the catalogue
 * is there, so a request that never answers must not keep the page blank: after this the page
 * goes on in Turkish.
 */
export const CATALOGUE_TIMEOUT_MS = 6_000;

export class CatalogueTimeoutError extends Error {
  constructor() {
    super(`The catalogue file did not arrive within ${CATALOGUE_TIMEOUT_MS} ms`);
    this.name = 'CatalogueTimeoutError';
  }
}

const isStaffNamespace = (namespace: string) =>
  (STAFF_NAMESPACES as readonly string[]).includes(namespace);

let english: Promise<Catalogues> | undefined;
let staff: Promise<StaffCatalogues> | undefined;

// A failed or timed-out request is forgotten, so the next attempt imports the file again.
function loadEnglish(): Promise<Catalogues> {
  english ??= import('./catalogues/en').then(
    (module) => module.catalogues,
    (error: unknown) => {
      english = undefined;
      throw error;
    },
  );
  return english;
}

function loadStaff(): Promise<StaffCatalogues> {
  staff ??= import('./catalogues/staff').then(
    (module) => module.catalogues,
    (error: unknown) => {
      staff = undefined;
      throw error;
    },
  );
  return staff;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new CatalogueTimeoutError());
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export type EnglishCatalogueResult =
  | { readonly status: 'loaded'; readonly catalogues: Catalogues }
  /** Offline, a failed request or a time-out: the page stays in Turkish and says so. */
  | { readonly status: 'failed'; readonly error: unknown }
  /** The file of this release is gone (a deploy since the page loaded): a newer version is there. */
  | { readonly status: 'outdated' }
  /** A failed import that names no file (WebKit): it may be gone, so the reload is offered too. */
  | { readonly status: 'unknown' }
  /** At start-up, for a file that is gone: the page reloads once. */
  | { readonly status: 'reloading' };

/** The file a failed import or stylesheet preload names, if any. */
function failedFileUrl(error: unknown): string | null {
  for (let current = error; current instanceof Error; current = current.cause) {
    const match = /(?:https?:\/\/[^\s'"]+|\/[^\s'"]+)\.(?:js|css)\b/.exec(current.message);
    if (match) return match[0];
  }
  return null;
}

/** How long the check of a failed file may take: the start-up waits for it. */
export const FILE_CHECK_TIMEOUT_MS = 3_000;

/**
 * Whether the file is gone from the server, asked past every cache: a 404 (or 410) means a deploy
 * replaced it; anything else (no answer in time, a 5xx, the file there after all) is a failed
 * request. An error that names no file (WebKit's "Importing a module script failed.") is unknown.
 */
async function failedFileState(error: unknown): Promise<'gone' | 'failed' | 'unknown'> {
  const url = failedFileUrl(error);
  if (!url) return 'unknown';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FILE_CHECK_TIMEOUT_MS);
  try {
    const response = await fetch(url, { method: 'HEAD', cache: 'no-store', signal: controller.signal });
    return response.status === 404 || response.status === 410 ? 'gone' : 'failed';
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches the English catalogues without adding them to i18next: the caller adds them all at once
 * ({@link addCatalogues}) and only if it still wants English, so a file that arrives after the
 * time-out or after another language was chosen is never half-applied.
 *
 * A chunk error while online is a missing file only when the server says so (VWC-01: a failed
 * request looks the same). A missing file is `outdated`, for the caller to offer the reload; only
 * at start-up (`reloadIfGone`, nothing typed yet) does it take the lazy routes' one guarded reload
 * per tab ({@link claimChunkReload}). Everything else is `failed`.
 */
export async function fetchEnglishCatalogues(
  timeoutMs: number = CATALOGUE_TIMEOUT_MS,
  { reloadIfGone = false }: { reloadIfGone?: boolean } = {},
): Promise<EnglishCatalogueResult> {
  try {
    const catalogues = await withTimeout(loadEnglish(), timeoutMs, () => {
      english = undefined;
    });
    return { status: 'loaded', catalogues };
  } catch (error: unknown) {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const state = offline || !isChunkLoadError(error) ? 'failed' : await failedFileState(error);
    if (state === 'failed') return { status: 'failed', error };
    if (state === 'unknown') return { status: 'unknown' };
    if (reloadIfGone && claimChunkReload()) {
      window.location.reload();
      return { status: 'reloading' };
    }
    return { status: 'outdated' };
  }
}

/** Adds every namespace of a language in one step, replacing what was there. */
export function addCatalogues(language: string, catalogues: Catalogues): void {
  for (const [namespace, catalogue] of Object.entries(catalogues)) {
    i18n.addResourceBundle(language, namespace, catalogue, true, true);
  }
}

async function readCatalogue(language: string, namespace: string): Promise<ResourceKey> {
  if (isStaffNamespace(namespace)) {
    return (await loadStaff())[language]?.[namespace] ?? {};
  }
  // Turkish is part of the start-up files; another language falls back to it.
  return language === 'en' ? ((await loadEnglish())[namespace] ?? {}) : {};
}

/**
 * i18next's backend for the catalogues that are not part of the start-up files. The app adds them
 * itself before they are needed ({@link fetchEnglishCatalogues}, {@link loadStaffCatalogues}),
 * because i18next marks a namespace whose read failed as failed for good and never asks again;
 * this backend only serves a read the app did not foresee.
 */
export const catalogueBackend: BackendModule = {
  type: 'backend',
  init() {},
  read(language, namespace, callback) {
    readCatalogue(language, namespace).then(
      (catalogue) => callback(null, catalogue),
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), null),
    );
  },
};

/**
 * Loads the moderation, analytics and administration catalogues of both languages before a staff
 * page renders, and adds them to i18next. It rejects when the file cannot be fetched in time, so
 * the route fails like a missing page module: a missing file of an old release gets the error
 * boundary's one guarded reload, any other failure its error screen, and the next attempt fetches
 * again.
 */
export async function loadStaffCatalogues(timeoutMs: number = CATALOGUE_TIMEOUT_MS): Promise<void> {
  if (STAFF_NAMESPACES.every((namespace) => i18n.hasResourceBundle('tr', namespace))) return;
  const catalogues = await withTimeout(loadStaff(), timeoutMs, () => {
    staff = undefined;
  });
  for (const [language, byNamespace] of Object.entries(catalogues)) {
    addCatalogues(language, byNamespace);
  }
}
