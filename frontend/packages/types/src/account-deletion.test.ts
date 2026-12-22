import { describe, expect, it } from 'vitest';
import { accountDeletionTexts } from './index';

describe('accountDeletionTexts', () => {
  it('has every sentence in both languages', () => {
    const tr = accountDeletionTexts('tr');
    const en = accountDeletionTexts('en');

    expect(tr.submit).toBe('Hesabımı kalıcı olarak sil');
    expect(en.submit).toBe('Delete my account for good');
    expect(Object.keys(en)).toEqual(Object.keys(tr));
    for (const text of [...Object.values(tr), ...Object.values(en)]) {
      expect(text.trim()).not.toBe('');
    }
  });
});
