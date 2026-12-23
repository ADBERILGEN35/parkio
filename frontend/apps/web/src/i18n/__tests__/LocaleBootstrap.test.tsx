import { LOCALE_STORAGE_KEY } from '@parkio/types';
import { act, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountMutationKey } from '@/data/hooks/useAccountMutation';
import { meKeys } from '@/data/keys';
import { LocaleBootstrap } from '@/i18n/LocaleBootstrap';
import { useLocaleStore } from '@/i18n/localeStore';
import { preferenceKey } from '@/pages/profile/useSavePreferences';
import { API_BASE, server } from '@/test/server';
import { resetAuth, renderWithProviders } from '@/test/utils';

function preferences(preferredLocale: string | null) {
  return http.get(`${API_BASE}/users/me/preferences`, () =>
    HttpResponse.json({ preferredRadiusMeters: 1500, notificationsEnabled: true, preferredLocale }),
  );
}

describe('LocaleBootstrap', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useLocaleStore.setState({ locale: 'en' });
  });

  it('gives a signed-in account without a language the default, not the browser language', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
    useLocaleStore.setState({ locale: 'en' });
    server.use(preferences(null));

    renderWithProviders(<LocaleBootstrap />, { authRoles: ['USER'] });

    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('tr'));
    expect(document.documentElement.lang).toBe('tr');
    // The fallback is not this device's choice.
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });

  it("gives the visitor's browser language back after signing out of an account without one", async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
    useLocaleStore.setState({ locale: 'en' });
    server.use(preferences(null));

    const { runtime } = renderWithProviders(<LocaleBootstrap />, { authRoles: ['USER'] });
    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('tr'));

    act(() => resetAuth(runtime));

    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('en'));
    expect(document.documentElement.lang).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });

  it('uses the explicit choice or the default, not the browser language, when the preferences cannot be read', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
    useLocaleStore.setState({ locale: 'en' });
    server.use(http.get(`${API_BASE}/users/me/preferences`, () => new HttpResponse(null, { status: 503 })));

    renderWithProviders(<LocaleBootstrap />, { authRoles: ['USER'] });

    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('tr'));
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });

  it('keeps the explicit choice made on this device when the account has no language', async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    useLocaleStore.setState({ locale: 'tr' });
    server.use(preferences(null));

    renderWithProviders(<LocaleBootstrap />, { authRoles: ['USER'] });

    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('en'));
  });

  it.each([
    ['leaves the page in the language that is being saved', 'preferredLocale', 'this', 'tr'],
    ['follows the stored language while something else is saved', 'notificationsEnabled', 'this', 'en'],
    ['follows the stored language while the last account still saves one', 'preferredLocale', 'the last', 'en'],
  ] as const)('%s when an older one is read', async (_what, field, account, shown) => {
    server.use(preferences('tr'));
    const { queryClient, runtime } = renderWithProviders(<LocaleBootstrap />, { authRoles: ['USER'] });
    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('tr'));

    const save = queryClient.getMutationCache().build(queryClient, {
      mutationKey: accountMutationKey(
        preferenceKey(field),
        account === 'this' ? runtime.authStore.getState().user?.id : 'account-1',
      ),
      mutationFn: () => new Promise<never>(() => undefined),
    });
    void save.execute(undefined);
    act(() => {
      queryClient.setQueryData(meKeys.preferencesLocaleBootstrap(), {
        preferredRadiusMeters: 1500,
        notificationsEnabled: true,
        preferredLocale: 'en',
      });
    });

    await act(() => new Promise((settle) => setTimeout(settle, 50)));
    expect(useLocaleStore.getState().locale).toBe(shown);
  });

  it("puts the account's language over a visitor's choice", async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'tr');
    useLocaleStore.setState({ locale: 'tr' });
    server.use(preferences('en'));

    renderWithProviders(<LocaleBootstrap />, { authRoles: ['USER'] });

    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('en'));
  });
});
