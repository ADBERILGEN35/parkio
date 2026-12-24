import { translations, type ParkioLocale, type TranslationKey } from './translations';

export type TranslateParams = Record<string, string | number>;
export type Translator = (key: TranslationKey, params?: TranslateParams) => string;

export function interpolate(template: string, params?: TranslateParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

/**
 * The words for a value the server learned after this app was built: the group's own word for that
 * (`status.<NEW>` is `status.UNKNOWN`), else "unknown", also where a table of keys had none for it.
 * Never the key, which says nothing to a driver.
 */
function textForUnknown(table: Partial<Record<string, string>>, key: string): string {
  const group = String(key).replace(/\.[^.]*$/, '');
  return table[`${group}.UNKNOWN`] ?? table['common.unknown'] ?? '';
}

/** `t()` for one language, for helpers outside React that are given the locale. */
export function translatorFor(locale: ParkioLocale): Translator {
  const table = translations[locale];
  return (key, params) => interpolate(table[key] ?? textForUnknown(table, key), params);
}
