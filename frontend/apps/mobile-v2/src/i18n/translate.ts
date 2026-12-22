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

/** `t()` for one language, for helpers outside React that are given the locale. */
export function translatorFor(locale: ParkioLocale): Translator {
  const table = translations[locale];
  return (key, params) => interpolate(table[key] ?? key, params);
}
