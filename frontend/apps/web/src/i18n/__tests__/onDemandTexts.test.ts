import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import '@/i18n/onDemandTexts';
import { withLocale } from '@/test/utils';

const key = 'onDemand:claimUndo.ended';

describe('texts that only some pages load', () => {
  it('has them in both languages', async () => {
    await withLocale('tr');
    expect(i18n.t(key)).toBe('Park oturumu sona erdi.');
    await withLocale('en');
    expect(i18n.t(key)).toBe('Your parking session has ended.');
  });

  it('adds them to an app that runs already, as when its page is opened later', async () => {
    await withLocale('tr');
    i18n.removeResourceBundle('tr', 'onDemand');
    expect(i18n.t(key)).not.toBe('Park oturumu sona erdi.');

    vi.resetModules();
    await import('@/i18n/onDemandTexts');

    expect(i18n.t(key)).toBe('Park oturumu sona erdi.');
  });

  // Read from the source: in a page's own test another page may have brought them, and a reader in Turkish would
  // see the key.
  it('come with every page and component that shows one', () => {
    const root = resolve(__dirname, '../..');
    const showing = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
      .map((file) => ({ name: basename(file), text: readFileSync(join(root, file), 'utf8') }))
      .filter(({ text }) => text.includes("'onDemand:"));

    expect(showing.map(({ name }) => name)).toEqual(expect.arrayContaining(['MapPage.tsx', 'NotificationsPage.tsx']));
    const without = showing.filter(({ text }) => !text.includes("import '@/i18n/onDemandTexts';"));
    expect(without.map(({ name }) => name)).toEqual([]);
  });
});
