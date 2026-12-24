import { describe, expect, it } from 'vitest';
import { apiErrorMessage, apiErrorMessages } from './api-error-catalogue';

describe('error catalogue texts', () => {
  // D-A3: the same 409 also refuses an appeal sent after its deadline, so the text gives no reason.
  it('says only that a decision cannot be appealed', () => {
    expect(apiErrorMessage('CASE_NOT_APPEALABLE', 'tr')).toBe('Bu karara itiraz edilemez.');
    expect(apiErrorMessage('CASE_NOT_APPEALABLE', 'en')).toBe('This decision cannot be appealed.');
  });

  it('says of a missing thing what may have happened to it, not that a "resource" is missing', () => {
    expect(apiErrorMessage('NOT_FOUND', 'tr')).toBe('Aradığınız şey bulunamadı. Silinmiş ya da taşınmış olabilir.');
    expect(apiErrorMessage('NOT_FOUND', 'en')).toBe('We could not find this. It may have been deleted or moved.');
  });

  // Both apps say "aktif park oturumu"; the catalogue said "etkin" in three sentences (AY-24).
  it('calls a running parking session "aktif", as the apps do', () => {
    const texts = Object.values(apiErrorMessages('tr'));
    expect(texts.filter((text) => /(?<!\p{L})etkin(?!\p{L})/iu.test(text))).toEqual([]);
    expect(apiErrorMessage('ACTIVE_PARKING_SESSION_EXISTS', 'tr')).toBe('Zaten aktif bir park oturumunuz var.');
  });
});
