import catalogue from './api-error-catalogue.json';
import type { ParkioLocale } from './locale';

/**
 * The shared error catalogue (#674): a Turkish and an English message for every code that the
 * Parkio services and the gateway put in an `ApiError` body, and for no other code. Both apps show
 * these messages instead of a backend's English `message`.
 *
 * `frontend/scripts/contracts/error-catalogue.mjs` checks the JSON against `services/` in frontend
 * and backend CI: a code emitted without an entry, or an entry for a code that nothing emits, fails.
 */
export type CataloguedErrorCode = keyof typeof catalogue;

export const API_ERROR_CATALOGUE: Readonly<Record<CataloguedErrorCode, Readonly<Record<ParkioLocale, string>>>> =
  catalogue;

export function isCataloguedErrorCode(code: string): code is CataloguedErrorCode {
  return Object.prototype.hasOwnProperty.call(API_ERROR_CATALOGUE, code);
}

/** The message for `code` in `locale`, or null for a code outside the catalogue. */
export function apiErrorMessage(code: string, locale: ParkioLocale): string | null {
  return isCataloguedErrorCode(code) ? API_ERROR_CATALOGUE[code][locale] : null;
}

/** Every catalogued message in `locale`, keyed by its code (for the apps' i18n resources). */
export function apiErrorMessages(locale: ParkioLocale): Record<CataloguedErrorCode, string> {
  return Object.fromEntries(
    Object.entries(API_ERROR_CATALOGUE).map(([code, messages]) => [code, messages[locale]]),
  ) as Record<CataloguedErrorCode, string>;
}
