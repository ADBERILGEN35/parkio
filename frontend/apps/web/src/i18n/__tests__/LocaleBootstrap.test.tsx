import { LOCALE_STORAGE_KEY } from '@parkio/types';
import { waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleBootstrap } from '@/i18n/LocaleBootstrap';
import { useLocaleStore } from '@/i18n/localeStore';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';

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
  });

  it('keeps the explicit choice made on this device when the account has no language', async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    useLocaleStore.setState({ locale: 'tr' });
    server.use(preferences(null));

    renderWithProviders(<LocaleBootstrap />, { authRoles: ['USER'] });

    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('en'));
  });

  it("puts the account's language over a visitor's choice", async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'tr');
    useLocaleStore.setState({ locale: 'tr' });
    server.use(preferences('en'));

    renderWithProviders(<LocaleBootstrap />, { authRoles: ['USER'] });

    await waitFor(() => expect(useLocaleStore.getState().locale).toBe('en'));
  });
});
