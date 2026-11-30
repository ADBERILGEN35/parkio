import { ParkioApiError } from '@parkio/api-client';
import { API_ERROR_CATALOGUE, type CataloguedErrorCode } from '@parkio/types';
import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { describeLocalizedApiError } from './map-api-error';

const BACKEND_TEXT = 'Backend English text.';

function apiError(status: number, code: string) {
  return new ParkioApiError(status, {
    code,
    message: BACKEND_TEXT,
    traceId: 'trace-674',
    timestamp: '2026-11-30T10:00:00Z',
  });
}

const CATALOGUED = Object.keys(API_ERROR_CATALOGUE) as CataloguedErrorCode[];

/**
 * #674: the web error renderer takes its messages from the shared catalogue, which maps every code
 * the services and the gateway emit. It never shows a backend's English `message`.
 */
describe('describeLocalizedApiError with the shared error catalogue', () => {
  it.each(['tr', 'en'] as const)('shows the catalogue message for every emitted code (%s)', (locale) => {
    const t = i18n.getFixedT(locale);
    for (const code of CATALOGUED) {
      expect({ code, described: describeLocalizedApiError(apiError(400, code), t) }).toEqual({
        code,
        described: { message: API_ERROR_CATALOGUE[code][locale], code, traceId: 'trace-674' },
      });
    }
  });

  // The codes the audit found shown in raw English (AUTH-09), and the ones mapped under names no
  // service emits (CON-01).
  it.each([
    [400, 'INVALID_RESET_TOKEN'],
    [409, 'EMAIL_ALREADY_EXISTS'],
    [403, 'REGISTRATION_CLOSED'],
    [403, 'REGISTRATION_INVITE_REQUIRED'],
    [403, 'REGISTRATION_INVITE_INVALID'],
    [400, 'WEAK_PASSWORD'],
    [400, 'VALIDATION_FAILED'],
    [403, 'ACCOUNT_NOT_VERIFIED'],
    [403, 'USER_NOT_ACTIVE'],
  ] as const)('describes %i %s in Turkish', (status, code) => {
    const described = describeLocalizedApiError(apiError(status, code), i18n.getFixedT('tr'));

    expect(described.message).toBe(API_ERROR_CATALOGUE[code].tr);
    expect(described.message).not.toBe(BACKEND_TEXT);
  });

  it('shows the Turkish generic message, not the backend text, for a code outside the catalogue', () => {
    const described = describeLocalizedApiError(apiError(409, 'NOT_A_CATALOGUED_CODE'), i18n.getFixedT('tr'));

    expect(described).toEqual({
      message: 'Bir şeyler ters gitti. Lütfen yeniden deneyin.',
      code: 'NOT_A_CATALOGUED_CODE',
      traceId: 'trace-674',
    });
  });
});
