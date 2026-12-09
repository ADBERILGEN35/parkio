import { afterEach, describe, expect, it, beforeAll, vi } from 'vitest';
import { DEFAULT_LOCALE, LOCALE_STORAGE_KEY } from '@parkio/types';
import { initI18n } from '@/i18n';
import { readStoredLocale, resolveInitialLocale, writeStoredLocale } from '@/i18n/locale-storage';
import { useLocaleStore } from '@/i18n/localeStore';
import { formatRelativeAgo } from '@/lib/format';

describe('i18n locale resolution', () => {
  beforeAll(async () => {
    localStorage.clear();
    await initI18n('tr');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('defaults to Turkish when neither the visitor nor the browser names a language Parkio offers', () => {
    localStorage.clear();
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE', 'fr']);
    expect(resolveInitialLocale()).toBe('tr');
  });

  it('takes the first language of the browser that Parkio offers when none is stored', () => {
    localStorage.clear();
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE', 'en-GB', 'tr-TR']);
    expect(resolveInitialLocale()).toBe('en');
  });

  it('keeps a stored choice over the browser language', () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'tr');
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
    expect(resolveInitialLocale()).toBe('tr');
    localStorage.clear();
  });

  it('persists explicit locale in localStorage', () => {
    writeStoredLocale('en');
    expect(readStoredLocale()).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
  });

  it('rejects unsupported locale values', () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'fr');
    expect(resolveInitialLocale()).toBe(DEFAULT_LOCALE);
  });

  it('sets html lang attribute', async () => {
    await initI18n('en');
    expect(document.documentElement.lang).toBe('en');
    await initI18n('tr');
    expect(document.documentElement.lang).toBe('tr');
  });

  it('switches the store at once and the document once English is shown', async () => {
    await initI18n('tr');
    useLocaleStore.getState().setLocale('en');
    expect(useLocaleStore.getState().locale).toBe('en');
    // <html lang> follows the language shown, which may need the English catalogue file first.
    await vi.waitFor(() => expect(document.documentElement.lang).toBe('en'));
  });

  it('formats relative time by locale', async () => {
    const iso = new Date(Date.now() - 5 * 60_000).toISOString();
    await initI18n('tr');
    expect(formatRelativeAgo(iso, 'tr')).toMatch(/dk|sa|gün|önce/);
    await initI18n('en');
    expect(formatRelativeAgo(iso, 'en')).toMatch(/m ago|h ago|d ago|minute/i);
  });
});