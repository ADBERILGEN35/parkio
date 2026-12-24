import type { ParkioLocale } from '@parkio/types';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from '@parkio/types';

export const FALLBACK_LOCALE: ParkioLocale = DEFAULT_LOCALE;

/** BCP-47 tags used with Intl formatters. */
export const INTL_LOCALE: Record<ParkioLocale, string> = {
  tr: 'tr-TR',
  en: 'en-US',
};

export const I18N_NAMESPACES = [
  'common',
  'auth',
  'navigation',
  'settings',
  'map',
  'parking',
  'media',
  'moderation',
  'analytics',
  'admin',
  'errors',
  'validation',
  'legal',
  'explore',
] as const;

export type I18nNamespace = (typeof I18N_NAMESPACES)[number];

/**
 * Read only on staff pages; their routes load these catalogues with the page. The texts of `onDemand`
 * also come with their pages, but as part of the page's own files (onDemandTexts.ts).
 */
export const STAFF_NAMESPACES = ['moderation', 'analytics', 'admin'] as const satisfies readonly I18nNamespace[];

export const DEFAULT_NS: I18nNamespace = 'common';

export function isSupportedLocale(value: unknown): value is ParkioLocale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}
