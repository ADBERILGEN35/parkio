import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { apiErrorMessages, normalizeLocale, type ParkioLocale } from '@parkio/types';
import { toast } from 'sonner';
import { addCatalogues, catalogueBackend, fetchEnglishCatalogues } from './catalogueBackend';
import { DEFAULT_NS, FALLBACK_LOCALE, I18N_NAMESPACES, STAFF_NAMESPACES } from './config';
import { applyDocumentLocale, resolveInitialLocale } from './locale-storage';
import { useLocaleStore } from './localeStore';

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
/** Counts language requests, so that only the latest one decides what is shown. */
let languageRequest = 0;

/**
 * The language the page is actually shown in: when a catalogue could not be fetched (offline,
 * failed request) i18next shows the Turkish fallback, and `<html lang>` must say so.
 */
function shownLocale(lng: string): ParkioLocale {
  const locale = normalizeLocale(lng);
  return i18n.hasResourceBundle(locale, DEFAULT_NS) ? locale : FALLBACK_LOCALE;
}

/**
 * Tells the user, in the language still shown, that English could not be loaded. When its file is
 * gone because a newer version was deployed, the reload is offered, never done by itself: the page
 * may hold what the user typed (VWC-01).
 */
function reportEnglishUnavailable(reason: 'failed' | 'outdated' | 'unknown'): void {
  const t = (key: string) => i18n.t(key, { lng: FALLBACK_LOCALE });
  // Sonner keeps a toast made before its Toaster mounts, so this also works on a first visit.
  if (reason === 'failed') {
    toast.error(t('common:language.englishUnavailable'), { id: 'language-unavailable' });
    return;
  }
  // Unknown: the browser named no file, so it may be gone as well; the reload is offered too.
  toast.error(t(reason === 'outdated' ? 'common:language.newVersion' : 'common:language.englishUnavailable'), {
    id: 'language-unavailable',
    duration: Infinity,
    action: { label: t('common:language.reload'), onClick: () => window.location.reload() },
  });
}

interface PreparedLocale {
  /** The language that can be shown: the one asked for, or Turkish. */
  readonly locale: ParkioLocale;
  /** English catalogues fetched before i18next was initialised, for its start-up resources. */
  readonly english?: Parameters<typeof addCatalogues>[1];
  /** Why English could not be loaded, to tell the user once the page shows Turkish. */
  readonly unavailable: false | 'failed' | 'outdated' | 'unknown';
}

/**
 * Makes sure the catalogues of `locale` are there: English is fetched (bounded by the catalogue
 * time-out) and, once i18next runs, added in one step. Falls back to Turkish when English could
 * not be loaded or the page is reloading for a new release.
 */
async function prepareLocale(locale: ParkioLocale): Promise<PreparedLocale> {
  if (locale === FALLBACK_LOCALE || (initialized && i18n.hasResourceBundle(locale, DEFAULT_NS))) {
    return { locale, unavailable: false };
  }
  // Only the start-up may reload by itself: nothing has been typed yet.
  const result = await fetchEnglishCatalogues(undefined, { reloadIfGone: !initialized });
  if (result.status === 'loaded') {
    return { locale, english: result.catalogues, unavailable: false };
  }
  return {
    locale: FALLBACK_LOCALE,
    unavailable: result.status === 'reloading' ? false : result.status,
  };
}

/**
 * Shows the app in `locale` and resolves with the language actually shown, which the locale store
 * keeps. English needs its catalogue file first; when that fails, the page stays in (or goes back
 * to) Turkish, and choosing English again fetches the file again. When a later request has
 * superseded this one, it changes nothing and resolves with `locale`.
 */
export async function showLanguage(locale: ParkioLocale): Promise<ParkioLocale> {
  const request = ++languageRequest;
  const prepared = await prepareLocale(locale);
  // A file that arrives after another language was chosen is not applied.
  if (request !== languageRequest) return locale;
  if (prepared.english) addCatalogues(prepared.locale, prepared.english);
  if (i18n.language !== prepared.locale) await i18n.changeLanguage(prepared.locale);
  applyDocumentLocale(shownLocale(prepared.locale));
  if (prepared.unavailable) reportEnglishUnavailable(prepared.unavailable);
  return prepared.locale;
}

/**
 * Initialize i18next once (safe to call from bootstrap and test setup). Resolves with the language
 * shown: an English start whose catalogue cannot be fetched in time starts in Turkish.
 */
export async function initI18n(explicitLocale?: ParkioLocale | null): Promise<typeof i18n> {
  const requested = resolveInitialLocale(explicitLocale);

  if (!initialized) {
    const request = ++languageRequest;
    const { locale, english, unavailable } = await prepareLocale(requested);
    await i18n.use(catalogueBackend).use(initReactI18next).init({
      resources: english ? { tr: turkish, en: english } : { tr: turkish },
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
    if (request === languageRequest) {
      applyDocumentLocale(shownLocale(locale));
      if (locale !== requested) useLocaleStore.setState({ locale });
      if (unavailable) reportEnglishUnavailable(unavailable);
    }
  } else if (i18n.language !== requested) {
    await showLanguage(requested);
  }

  return i18n;
}

export default i18n;
