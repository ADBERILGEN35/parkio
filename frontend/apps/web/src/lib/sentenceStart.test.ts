import { describe, expect, it } from 'vitest';
import { sentenceStart } from './sentenceStart';

describe('sentenceStart', () => {
  it.each([
    ['ilk durak', 'tr', 'İlk durak'],
    ['ilk stop', 'en', 'Ilk stop'],
    ['mevcut konumunuz yakını', 'tr', 'Mevcut konumunuz yakını'],
    ['Near iZmir', 'en', 'Near iZmir'],
    ['', 'tr', ''],
  ])('starts %j with a capital letter in %s', (text, language, expected) => {
    expect(sentenceStart(text, language)).toBe(expected);
  });
});
