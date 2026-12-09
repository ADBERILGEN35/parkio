import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { readStoredLocale } from '@/i18n/locale-storage';
import { useLocaleStore } from '@/i18n/localeStore';
import { createTestAppRuntime, renderWithProviders, withLocale } from '@/test/utils';
import { AuthSplitLayout } from './AuthSplitLayout';

describe('AuthSplitLayout', () => {
  it('draws its hero from the bundle and points at no other origin (CL-F39.2)', async () => {
    const { container } = renderWithProviders(
      <AuthSplitLayout title="Sign in" subtitle="Welcome back">
        <p>Form</p>
      </AuthSplitLayout>,
    );

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    // Only same-origin images remain (the brand mark); the hero is drawn, not fetched.
    const sources = [...container.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? '');
    expect(sources.every((src) => src.startsWith('/') && !src.startsWith('//'))).toBe(true);
    const hero = container.querySelector('aside svg');
    expect(hero).not.toBeNull();
    expect(hero).toHaveAttribute('aria-hidden', 'true');
    expect(container.innerHTML).not.toMatch(/(?:src|href|srcset)="https?:|url\(\s*['"]?https?:/i);
    expect(container.innerHTML).not.toContain('unsplash');
  });

  it('lets a signed-out visitor switch the language', async () => {
    await withLocale('tr');
    useLocaleStore.setState({ locale: 'tr' });
    renderWithProviders(
      <AuthSplitLayout title="Giriş" subtitle="Hoş geldiniz">
        <p>Form</p>
      </AuthSplitLayout>,
    );

    const group = await screen.findByRole('group', { name: 'Dil' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Türkçe' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.setup().click(screen.getByRole('button', { name: 'English' }));

    expect(await screen.findByRole('group', { name: 'Language' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.lang).toBe('en');
    expect(useLocaleStore.getState().locale).toBe('en');
  });

  it('applies a link language on any signed-out page', async () => {
    await withLocale('tr');
    useLocaleStore.setState({ locale: 'tr' });
    renderWithProviders(
      <AuthSplitLayout title="Şifre" subtitle="Sıfırla">
        <p>Form</p>
      </AuthSplitLayout>,
      { initialEntries: ['/forgot-password?lang=en'] },
    );

    expect(await screen.findByRole('group', { name: 'Language' })).toBeInTheDocument();
    expect(useLocaleStore.getState().locale).toBe('en');
  });

  it('leaves the language to the account for a signed-in user, as on the legal pages', async () => {
    renderWithProviders(
      <AuthSplitLayout title="Terms" subtitle="Draft">
        <p>Text</p>
      </AuthSplitLayout>,
      { authRoles: ['USER'] },
    );

    expect(await screen.findByRole('heading', { name: 'Terms' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Language' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Türkçe' })).not.toBeInTheDocument();
  });

  it('does not let a link language change the interface of a signed-in user', async () => {
    await withLocale('tr');
    useLocaleStore.setState({ locale: 'tr' });
    renderWithProviders(
      <AuthSplitLayout title="Koşullar" subtitle="Taslak">
        <p>Metin</p>
      </AuthSplitLayout>,
      { authRoles: ['USER'], initialEntries: ['/terms?lang=en'] },
    );

    expect(await screen.findByRole('heading', { name: 'Koşullar' })).toBeInTheDocument();
    expect(useLocaleStore.getState().locale).toBe('tr');
    expect(document.documentElement.lang).toBe('tr');
  });
  // A signed-in user's new tab or reload renders the public pages while the session restore is
  // still pending, signed out as far as the page can tell yet.
  describe('a link language while the session restore is pending', () => {
    async function renderRestoring() {
      await withLocale('tr');
      useLocaleStore.setState({ locale: 'tr' });
      localStorage.clear();
      const runtime = createTestAppRuntime(undefined, ['/terms?lang=en'], { bootstrapPending: true });
      renderWithProviders(
        <AuthSplitLayout title="Terms" subtitle="Draft">
          <p>Text</p>
        </AuthSplitLayout>,
        { runtime, initialEntries: ['/terms?lang=en'] },
      );
      expect(await screen.findByRole('heading', { name: 'Terms' })).toBeInTheDocument();
      expect(useLocaleStore.getState().locale).toBe('en');
      expect(readStoredLocale()).toBeNull();
      return runtime;
    }

    it('is never stored when the restore ends signed in', async () => {
      const runtime = await renderRestoring();

      act(() => runtime.authStore.getState().setSession('access-1', {
        id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
        email: 'tester@parkio.dev',
        status: 'ACTIVE',
        roles: ['USER'],
      }));

      expect(runtime.authStore.getState().lifecycle).toBe('authenticated');
      expect(readStoredLocale()).toBeNull();
    });

    it('is stored once the restore ends signed out', async () => {
      const runtime = await renderRestoring();

      act(() => runtime.authStore.getState().endBootstrap());

      expect(runtime.authStore.getState().lifecycle).toBe('anonymous');
      expect(readStoredLocale()).toBe('en');
      expect(useLocaleStore.getState().locale).toBe('en');
    });
  });
});
