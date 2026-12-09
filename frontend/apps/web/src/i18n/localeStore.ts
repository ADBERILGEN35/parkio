import type { ParkioLocale } from '@parkio/types';
import i18n from 'i18next';
import { create } from 'zustand';
import { showLanguage } from './index';
import { resolveInitialLocale, writeStoredLocale } from './locale-storage';

interface LocaleState {
  locale: ParkioLocale;
  /** Switch UI language immediately and persist to localStorage. */
  setLocale: (locale: ParkioLocale) => void;
  /**
   * Apply a server preference without treating it as a fresh user choice
   * unless it differs from the current locale (still writes local storage so
   * anonymous revisit after logout keeps the last authenticated choice).
   */
  syncFromServer: (locale: ParkioLocale) => void;
  /**
   * Show a language that nobody chose (a signed-in account without one, or the visitor's language
   * again after sign-out) without storing it as this device's explicit choice.
   */
  showWithoutStoring: (locale: ParkioLocale) => void;
}

export const useLocaleStore = create<LocaleState>((set, get) => {
  /**
   * Shows the language and keeps the store on the language actually shown: when English cannot be
   * loaded the page stays in Turkish (and says so), the store says Turkish, and choosing English
   * again is a new attempt. `<html lang>` follows the shown language (`showLanguage`).
   */
  const show = (locale: ParkioLocale) => {
    set({ locale });
    void showLanguage(locale).then((shown) => {
      if (shown !== locale && get().locale === locale) set({ locale: shown });
    });
  };
  const applyLocale = (locale: ParkioLocale) => {
    // The choice is kept even if English cannot be loaded now: the next visit tries it again.
    writeStoredLocale(locale);
    show(locale);
  };

  return {
    locale: resolveInitialLocale(),

    setLocale(locale) {
      if (get().locale === locale && i18n.language === locale) return;
      applyLocale(locale);
    },

    syncFromServer(locale) {
      if (get().locale === locale && i18n.language === locale) return;
      applyLocale(locale);
    },

    showWithoutStoring(locale) {
      if (get().locale === locale && i18n.language === locale) return;
      show(locale);
    },
  };
});
