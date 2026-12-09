import { DEFAULT_LOCALE, LOCALE_STORAGE_KEY, normalizeLocale, type ParkioLocale } from '@parkio/types';

export function readStoredLocale(): ParkioLocale | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (!raw) return null;
    return normalizeLocale(raw);
  } catch {
    return null;
  }
}

export function writeStoredLocale(locale: ParkioLocale): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // ignore quota / privacy mode
  }
}

/** The first language of the browser's list that Parkio offers, if any. */
export function readBrowserLocale(): ParkioLocale | null {
  if (typeof navigator === 'undefined') return null;
  const tags = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const tag of tags) {
    const base = typeof tag === 'string' ? tag.trim().toLowerCase().split('-')[0] : '';
    if (base === 'tr' || base === 'en') return base;
  }
  return null;
}

/** A link's language, then the visitor's own choice, then the browser's, then Turkish. */
export function resolveInitialLocale(explicit?: ParkioLocale | null): ParkioLocale {
  return explicit ?? readStoredLocale() ?? readBrowserLocale() ?? DEFAULT_LOCALE;
}

export function applyDocumentLocale(locale: ParkioLocale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale;
}
