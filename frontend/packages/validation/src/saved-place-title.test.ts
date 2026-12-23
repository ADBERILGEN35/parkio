import { describe, expect, it } from 'vitest';
import { savedPlaceTitle } from './saved-place-title';

const TURKISH = { HOME: 'Ev', WORK: 'İş' };

describe('savedPlaceTitle', () => {
  it.each([
    ['HOME', 'Home', 'Ev'],
    ['WORK', 'Work', 'İş'],
  ] as const)('shows the word of the app for a %s place without a label of its own', (kind, label, word) => {
    expect(savedPlaceTitle({ kind, label, labelIsDefault: true }, TURKISH)).toBe(word);
    expect(savedPlaceTitle({ kind, label: '  ' }, TURKISH)).toBe(word);
  });

  it('keeps a label the user gave, even when it is the English word', () => {
    expect(savedPlaceTitle({ kind: 'HOME', label: ' Home ', labelIsDefault: false }, TURKISH)).toBe('Home');
    expect(savedPlaceTitle({ kind: 'WORK', label: 'Ofis' }, TURKISH)).toBe('Ofis');
  });

  it('keeps the label of any other place', () => {
    expect(savedPlaceTitle({ kind: 'CUSTOM', label: 'Kordon', labelIsDefault: true }, TURKISH)).toBe('Kordon');
  });

  it('falls back to the English words of the server without the words of the app', () => {
    expect(savedPlaceTitle({ kind: 'HOME', label: 'Home', labelIsDefault: true })).toBe('Home');
    expect(savedPlaceTitle({ kind: 'WORK', label: '' })).toBe('Work');
  });
});
