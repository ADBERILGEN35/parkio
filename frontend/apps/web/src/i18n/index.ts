import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { apiErrorMessages, normalizeLocale, type ParkioLocale } from '@parkio/types';
import { catalogueBackend } from './catalogueBackend';
import { DEFAULT_NS, FALLBACK_LOCALE, I18N_NAMESPACES, STAFF_NAMESPACES } from './config';
import { applyDocumentLocale, resolveInitialLocale } from './locale-storage';

import trAuth from './locales/tr/auth.json';
import trCommon from './locales/tr/common.json';
import trErrors from './locales/tr/errors.json';
import trLegal from './locales/tr/legal.json';
import trExplore from './locales/tr/explore.json';
import trMap from './locales/tr/map.json';
import trMedia from './locales/tr/media.json';
import trNavigation from './locales/tr/navigation.json';
import trParking from './locales/tr/parking.json';
import trSettings from './locales/tr/settings.json';
import trValidation from './locales/tr/validation.json';

// Turkish is the default and the fallback language, so its catalogues come with the start-up
// files. English and the staff catalogues are fetched when a page needs them: i18next asks the
// backend below before it switches language or renders a namespace for the first time.
const turkish = {
  common: trCommon,
  auth: trAuth,
  navigation: trNavigation,
  settings: trSettings,
  map: trMap,
  parking: trParking,
  media: trMedia,
  // `errors:code.<CODE>` is the shared error catalogue (#674): every code the services and the
  // gateway emit, with one message per locale for both apps.
  errors: { ...trErrors, code: apiErrorMessages('tr') },
  validation: trValidation,
  legal: trLegal,
  explore: trExplore,
};

let initialized = false;

/**
 * The language the page is actually shown in: when a catalogue could not be fetched (offline,
 * failed request) i18next shows the Turkish fallback, and `<html lang>` must say so.
 */
function shownLocale(lng: string): ParkioLocale {
  const locale = normalizeLocale(lng);
  return i18n.hasResourceBundle(locale, DEFAULT_NS) ? locale : FALLBACK_LOCALE;
}

/** Initialize i18next once (safe to call from bootstrap and test setup). */
export async function initI18n(explicitLocale?: ParkioLocale | null): Promise<typeof i18n> {
  const locale = resolveInitialLocale(explicitLocale);

  if (!initialized) {
    await i18n.use(catalogueBackend).use(initReactI18next).init({
      resources: { tr: turkish },
      partialBundledLanguages: true,
      lng: locale,
      fallbackLng: FALLBACK_LOCALE,
      defaultNS: DEFAULT_NS,
      ns: I18N_NAMESPACES.filter((ns) => !(STAFF_NAMESPACES as readonly string[]).includes(ns)),
      interpolation: { escapeValue: false },
      returnNull: false,
      returnEmptyString: false,
      // Surface missing keys in non-production builds.
      saveMissing: import.meta.env.DEV,
      missingKeyHandler: import.meta.env.DEV
        ? (_lngs, ns, key) => {
            console.warn(`[i18n] Missing key: ${ns}:${key}`);
          }
        : undefined,
    });
    i18n.on('languageChanged', (lng) => {
      applyDocumentLocale(shownLocale(lng));
    });
    initialized = true;
  } else if (i18n.language !== locale) {
    await i18n.changeLanguage(locale);
  }

  applyDocumentLocale(shownLocale(locale));
  return i18n;
}

export default i18n;
