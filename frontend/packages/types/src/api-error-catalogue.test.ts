import { describe, expect, it } from 'vitest';
import { apiErrorMessage } from './api-error-catalogue';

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
});
