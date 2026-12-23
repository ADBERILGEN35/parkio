import { useEffect, useRef } from 'react';
import { DEFAULT_LOCALE, normalizeLocale } from '@parkio/types';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/auth/store';
import { accountMutationKey } from '@/data/hooks/useAccountMutation';
import { useMyPreferencesLocaleBootstrapQuery } from '@/data/hooks/useMeQueries';
import { meKeys } from '@/data/keys';
import { readStoredLocale, resolveInitialLocale } from '@/i18n/locale-storage';
import { useLocaleStore } from '@/i18n/localeStore';

/**
 * When authenticated, restore the server-side locale preference on bootstrap/login.
 * The browser's language is only a signed-out visitor's hint: an account without a stored
 * language (or whose preferences cannot be read) gets this device's explicit choice, else the
 * default (Turkish), as before. Only a language the account has is stored; a fallback is shown
 * without being stored, and after sign-out the visitor's own language applies again.
 * Logout keeps the last explicit device locale (localStorage).
 */
export function LocaleBootstrap() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const accountId = useAuthStore((s) => s.user?.id);
  const syncFromServer = useLocaleStore((s) => s.syncFromServer);
  const showWithoutStoring = useLocaleStore((s) => s.showWithoutStoring);

  const queryClient = useQueryClient();
  const preferencesQuery = useMyPreferencesLocaleBootstrapQuery({ enabled: isAuthenticated });
  const settled = preferencesQuery.isSuccess || preferencesQuery.isError;
  const preferredLocale = preferencesQuery.isSuccess ? preferencesQuery.data?.preferredLocale : null;
  const wasAuthenticated = useRef(false);

  useEffect(() => {
    if (!isAuthenticated) {
      if (wasAuthenticated.current) showWithoutStoring(resolveInitialLocale());
      wasAuthenticated.current = false;
      return;
    }
    wasAuthenticated.current = true;
    if (!settled) return;
    // While a language chosen in the profile is on its way, the one read here is older.
    const saves = accountMutationKey([...meKeys.preferences(), 'preferredLocale'], accountId);
    if (queryClient.isMutating({ mutationKey: saves })) return;
    if (preferredLocale) syncFromServer(normalizeLocale(preferredLocale));
    else showWithoutStoring(readStoredLocale() ?? DEFAULT_LOCALE);
  }, [queryClient, isAuthenticated, accountId, settled, preferredLocale, syncFromServer, showWithoutStoring]);

  return null;
}
