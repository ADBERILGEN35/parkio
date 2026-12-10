import { describe, expect, it } from 'vitest';
import { apiErrorMessage } from './api-error-catalogue';

describe('error catalogue texts', () => {
  // D-A3: the same 409 also refuses an appeal sent after its deadline, so the text gives no reason.
  it('says only that a decision cannot be appealed', () => {
    expect(apiErrorMessage('CASE_NOT_APPEALABLE', 'tr')).toBe('Bu karara itiraz edilemez.');
    expect(apiErrorMessage('CASE_NOT_APPEALABLE', 'en')).toBe('This decision cannot be appealed.');
  });
});
