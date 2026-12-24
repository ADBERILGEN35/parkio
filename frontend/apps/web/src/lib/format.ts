import type { ParkioLocale } from '@parkio/types';
import { DEFAULT_LOCALE } from '@parkio/types';
import i18n from 'i18next';
import { INTL_LOCALE } from '@/i18n/config';

function resolveLocale(locale?: ParkioLocale): ParkioLocale {
  return locale ?? (i18n.language as ParkioLocale) ?? DEFAULT_LOCALE;
}

function formatDateAndTime(value: string, timeStyle: 'short' | 'medium', locale?: ParkioLocale): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(INTL_LOCALE[resolveLocale(locale)], { dateStyle: 'medium', timeStyle });
}

/** A backend ISO instant for display, to the minute; falls back to the raw value. */
export function formatInstant(value: string, locale?: ParkioLocale): string {
  return formatDateAndTime(value, 'short', locale);
}

/** The same with seconds, for the staff audit list: there the order within a minute matters. */
export function formatInstantWithSeconds(value: string, locale?: ParkioLocale): string {
  return formatDateAndTime(value, 'medium', locale);
}

/** `2022-11-25` → `Kasım 2022`; null when the value is no date. */
export function formatMonth(day: string, locale?: ParkioLocale): string | null {
  const date = new Date(day);
  if (Number.isNaN(date.getTime())) return null;
  // A day without a time is midnight in UTC, which is the day before in half of the world.
  return date.toLocaleDateString(INTL_LOCALE[resolveLocale(locale)], { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * A count, sum or share in the app language's grouping (`12.345` in Turkish, `12,345` in English);
 * float noise is cut at two decimals unless `options` says otherwise.
 */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions, locale?: ParkioLocale): string {
  return new Intl.NumberFormat(INTL_LOCALE[resolveLocale(locale)], { maximumFractionDigits: 2, ...options }).format(
    value,
  );
}

const ONE_DECIMAL = { minimumFractionDigits: 1, maximumFractionDigits: 1 };

/** `1572864` → `1.5 MB`, with the app language's decimal mark (`1,5 MB` in Turkish). */
export function formatFileSize(bytes: number, locale?: ParkioLocale): string {
  if (bytes < 1024) return `${bytes} B`;
  // Rounded before the unit is chosen: a size just under 1 MB is "1.0 MB", not "1,024.0 KB".
  const kb = Math.round((bytes / 1024) * 10) / 10;
  if (kb < 1024) return `${formatNumber(kb, ONE_DECIMAL, locale)} KB`;
  return `${formatNumber(bytes / 1024 / 1024, ONE_DECIMAL, locale)} MB`;
}

/** `STREET_PARKING` → `Street parking`. Tolerant of unknown enum values. */
export function humanizeEnum(value: string): string {
  const words = value.toLowerCase().split('_').join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

type EnumTranslate = (key: string, options?: Record<string, unknown>) => string;

/**
 * Looks up a backend enum under one or more `common` groups (default `enums`),
 * then a localized generic unknown, then English humanize as last resort.
 */
export function enumLabel(
  value: string,
  t: EnumTranslate,
  groups: string[] = ['enums'],
): string {
  for (const group of groups) {
    const key = `${group}.${value}`;
    const translated = t(key, { ns: 'common', defaultValue: '' });
    if (translated && translated !== key && translated !== '') return translated;
  }
  const unknown = t('unknownEnum', { ns: 'common', defaultValue: '' });
  if (unknown) return unknown;
  return humanizeEnum(value);
}

/**
 * Second line under a vehicle option that names its counterpart in the other
 * vocabulary (`common.vehicleOptions`, #811): the profile's "Small car" is the share
 * form's "Hatchback". Undefined for options that need no second line.
 */
export function vehicleFitCaption(value: string, t: EnumTranslate): string | undefined {
  const key = `vehicleOptions.${value}`;
  // Most options have none, by design: asked for with `t`, each would be logged as a missing key.
  return i18n.exists(key, { ns: 'common' }) ? t(key, { ns: 'common' }) : undefined;
}

/**
 * Compact relative age for a past instant.
 * Uses `Intl.RelativeTimeFormat` for minute/hour/day units and i18n for "just now".
 */
export function formatRelativeAgo(
  value: string,
  locale?: ParkioLocale,
  now: Date = new Date(),
): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const lng = resolveLocale(locale);
  const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
  if (minutes < 1) {
    return i18n.t('common:relative.justNow', { lng });
  }
  const rtf = new Intl.RelativeTimeFormat(INTL_LOCALE[lng], { numeric: 'always', style: 'narrow' });
  if (minutes < 60) return rtf.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return rtf.format(-hours, 'hour');
  return rtf.format(-Math.floor(hours / 24), 'day');
}

/** Remaining validity until an instant: localized “left” / “Expired”. */
export function formatRemaining(
  value: string,
  locale?: ParkioLocale,
  now: Date = new Date(),
): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const lng = resolveLocale(locale);
  const remainingMs = date.getTime() - now.getTime();
  if (remainingMs <= 0) {
    return i18n.t('common:relative.expired', { lng });
  }
  const minutes = Math.floor(remainingMs / 60_000);
  // The last minute is still time left: "expired" here once labelled live spots early.
  if (minutes < 1) {
    return i18n.t('common:relative.lessThanMinuteLeft', { lng });
  }
  if (minutes < 60) {
    return i18n.t('common:relative.minutesLeft', { lng, count: minutes });
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return i18n.t('common:relative.hoursLeft', { lng, count: hours });
  }
  return i18n.t('common:relative.daysLeft', { lng, count: Math.floor(hours / 24) });
}
