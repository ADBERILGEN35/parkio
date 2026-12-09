import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import enCommon from '../locales/en/common.json';
import trAdmin from '../locales/tr/admin.json';
import enModeration from '../locales/en/moderation.json';

function read(language: string, namespace: string): Promise<unknown> {
  return import('../catalogueBackend').then(
    ({ catalogueBackend }) =>
      new Promise((resolve, reject) => {
        catalogueBackend.read(language, namespace, (error, data) =>
          error ? reject(error) : resolve(data),
        );
      }),
  );
}

afterEach(() => {
  vi.doUnmock('../catalogues/staff');
  vi.resetModules();
});

describe('catalogue backend', () => {
  it('reads the English and the staff catalogues that are not in the start-up files', async () => {
    await expect(read('en', 'common')).resolves.toEqual(enCommon);
    await expect(read('tr', 'admin')).resolves.toEqual(trAdmin);
    await expect(read('en', 'moderation')).resolves.toEqual(enModeration);
  });

  it('gives nothing for Turkish, which is bundled, and for a language Parkio does not offer', async () => {
    await expect(read('tr', 'common')).resolves.toEqual({});
    await expect(read('de', 'common')).resolves.toEqual({});
  });

  it('fails a staff page whose catalogues cannot be fetched, and fetches them again next time', async () => {
    let attempts = 0;
    vi.doMock('../catalogues/staff', async (importOriginal) => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('Failed to fetch dynamically imported module');
      return importOriginal();
    });
    const { loadStaffCatalogues } = await import('../catalogueBackend');

    await expect(loadStaffCatalogues()).rejects.toThrow();
    await expect(loadStaffCatalogues()).resolves.toBeUndefined();
    expect(attempts).toBe(2);
  });
});

describe('language shown when a catalogue is missing', () => {
  it('marks the page Turkish when the English catalogue could not be fetched', async () => {
    const english = i18n.getResourceBundle('en', 'common') as Record<string, unknown>;
    i18n.removeResourceBundle('en', 'common');
    try {
      await i18n.changeLanguage('tr');
      await i18n.changeLanguage('en');
      // i18next shows the Turkish fallback text; assistive technology must read it as Turkish.
      expect(i18n.t('actions.cancel')).toBe('İptal');
      expect(document.documentElement.lang).toBe('tr');
    } finally {
      i18n.addResourceBundle('en', 'common', english);
      await i18n.changeLanguage('tr');
      await i18n.changeLanguage('en');
    }
    expect(document.documentElement.lang).toBe('en');
  });
});
