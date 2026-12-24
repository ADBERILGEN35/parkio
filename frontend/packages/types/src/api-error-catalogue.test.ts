import { describe, expect, it } from 'vitest';
import { apiErrorMessage, apiErrorMessages } from './api-error-catalogue';

describe('error catalogue texts', () => {
  // D-A3: the same 409 also refuses an appeal sent after its deadline, so the text gives no reason.
  it('says only that a decision cannot be appealed', () => {
    expect(apiErrorMessage('CASE_NOT_APPEALABLE', 'tr')).toBe('Bu karara itiraz edilemez.');
    expect(apiErrorMessage('CASE_NOT_APPEALABLE', 'en')).toBe('This decision cannot be appealed.');
  });

  // Both apps say "aktif park oturumu"; the catalogue said "etkin" in three sentences (AY-24).
  it('calls a running parking session "aktif", as the apps do', () => {
    const texts = Object.values(apiErrorMessages('tr'));
    expect(texts.filter((text) => /(?<!\p{L})etkin(?!\p{L})/iu.test(text))).toEqual([]);
    expect(apiErrorMessage('ACTIVE_PARKING_SESSION_EXISTS', 'tr')).toBe('Zaten aktif bir park oturumunuz var.');
  });
});
