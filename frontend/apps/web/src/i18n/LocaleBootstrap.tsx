import { useEffect } from 'react';
import { DEFAULT_LOCALE, normalizeLocale } from '@parkio/types';
import { useAuthStore } from '@/auth/store';
import { useMyPreferencesLocaleBootstrapQuery } from '@/data/hooks/useMeQueries';
import { readStoredLocale } from '@/i18n/locale-storage';
import { useLocaleStore } from '@/i18n/localeStore';

/**
 * When authenticated, restore the server-side locale preference on bootstrap/login.
 * The browser's language is only a signed-out visitor's hint: an account without a stored
 * language keeps this device's explicit choice, else the default (Turkish), as before.
 * Logout keeps the last explicit device locale (localStorage).
 */
export function LocaleBootstrap() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const syncFromServer = useLocaleStore((s) => s.syncFromServer);

  const preferencesQuery = useMyPreferencesLocaleBootstrapQuery({ enabled: isAuthenticated });
  const loaded = preferencesQuery.isSuccess;
  const preferredLocale = preferencesQuery.data?.preferredLocale;

  useEffect(() => {
    if (!isAuthenticated || !loaded) return;
    syncFromServer(preferredLocale ? normalizeLocale(preferredLocale) : (readStoredLocale() ?? DEFAULT_LOCALE));
  }, [isAuthenticated, loaded, preferredLocale, syncFromServer]);

  return null;
}
