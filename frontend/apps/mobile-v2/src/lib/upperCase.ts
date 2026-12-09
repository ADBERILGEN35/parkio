import type { ParkioLocale } from '@/i18n/translations';

/**
 * Upper-cases text by the app language's rules, not the device's: Turkish maps i to İ and ı to I.
 * Done by hand rather than with `toLocaleUpperCase('tr-TR')`, whose result depends on the
 * engine's Intl data (a build without it upper-cases i to a dotless I).
 */
export function upperCaseFor(text: string, locale: ParkioLocale): string {
  if (locale === 'tr') {
    return text.replace(/i/g, 'İ').replace(/ı/g, 'I').toUpperCase();
  }
  return text.toUpperCase();
}
