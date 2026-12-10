import { ParkioApiError, toParkioError } from '@parkio/api-client';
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

/** Codes whose closing sentence carries more than the retry: refresh, check the details, wait for a decision. */
const KEPT_WHOLE: readonly string[] = [
  'BAD_REQUEST',
  'CASE_NOT_RESOLVED',
  'CONFLICT',
  'CSRF_TOKEN_REQUIRED',
  'IDEMPOTENCY_KEY_CONFLICT',
  'INVALID_REQUEST',
  'REQUEST_REJECTED',
  'WAITLIST_CONSENT_TIMESTAMP_INVALID',
  'WAITLIST_CONSENT_VERSION_INVALID',
];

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

  // A code outside the catalogue falls back by status; a catalogued code wins whatever the status,
  // in the same order as describeAuthError and mobile describeApiError.
  it.each([
    [401, 'errors:common.sessionExpired'],
    [403, 'errors:common.forbidden'],
    [404, 'errors:common.notFound'],
    [429, 'errors:common.rateLimited'],
    [500, 'errors:common.serviceUnavailable'],
    [503, 'errors:common.serviceUnavailable'],
  ] as const)('describes %i with a code outside the catalogue by its status', (status, key) => {
    const t = i18n.getFixedT('tr');
    const described = describeLocalizedApiError(apiError(status, 'NOT_A_CATALOGUED_CODE'), t);

    expect(described.message).toBe(t(key));
    expect(described.message).not.toBe(BACKEND_TEXT);
  });

  it('describes a 429 without a code as rate limiting', () => {
    // A 429 without a body has no code (#688). The gateway's limiter sends an envelope since #733,
    // but another hop, or an older gateway, may not.
    const t = i18n.getFixedT('tr');

    expect(describeLocalizedApiError(toParkioError(429, ''), t).message).toBe(t('errors:common.rateLimited'));
  });

  it('describes the gateway limiter\'s RATE_LIMITED 429 as rate limiting, with its trace id', () => {
    // #733: the limiter's 429 is the gateway's ApiError, with the request's trace id.
    const t = i18n.getFixedT('tr');
    const described = describeLocalizedApiError(
      toParkioError(429, {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Try again later.',
        traceId: 'corr-rate-limited',
        timestamp: '2026-12-01T10:00:00Z',
      }),
      t,
    );

    expect(described.message).toBe(t('errors:common.rateLimited'));
    expect(described.code).toBe('RATE_LIMITED');
    expect(described.traceId).toBe('corr-rate-limited');
  });

  it('describes a catalogued 5xx code from the catalogue, not as an unavailable service', () => {
    const t = i18n.getFixedT('tr');
    const described = describeLocalizedApiError(apiError(503, 'MEDIA_SCAN_UNAVAILABLE'), t);

    expect(described.message).toBe(API_ERROR_CATALOGUE.MEDIA_SCAN_UNAVAILABLE.tr);
    expect(described.message).not.toBe(t('errors:common.serviceUnavailable'));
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

/** The server's `Retry-After` on a 429 or 503 is shown as a wait, never acted on by itself. */
describe('describeLocalizedApiError with a wait', () => {
  const t = i18n.getFixedT('en');
  const limited = (status: number, code: string, retryAfterMs?: number) =>
    new ParkioApiError(
      status,
      { code, message: BACKEND_TEXT, traceId: 'trace-674', timestamp: '2026-11-30T10:00:00Z' },
      retryAfterMs === undefined ? {} : { retryAfterMs },
    );

  it('puts the seconds, minutes or hours the server asked to wait in place of the vague sentence', () => {
    expect(describeLocalizedApiError(limited(429, 'RATE_LIMITED', 30_000), t).message).toBe(
      'Too many attempts. Wait 30 seconds before trying again.',
    );
    expect(describeLocalizedApiError(limited(503, '', 90_000), t).message).toBe(
      'Service is temporarily unavailable. Wait 2 minutes before trying again.',
    );
    expect(describeLocalizedApiError(limited(429, '', 1_000), t).message).toBe(
      'Too many attempts. Wait 1 second before trying again.',
    );
    expect(describeLocalizedApiError(limited(429, '', 9_000_000), t).message).toBe(
      'Too many attempts. Wait 3 hours before trying again.',
    );
    expect(describeLocalizedApiError(limited(429, '', 45_000), i18n.getFixedT('tr')).message).toBe(
      'Çok fazla deneme yapıldı. 45 saniye bekleyip yeniden deneyin.',
    );
  });

  it('keeps a message without a vague closing sentence and adds the wait after it', () => {
    expect(describeLocalizedApiError(limited(503, 'RECOMMENDATIONS_DISABLED', 59 * 60_000), t).message).toBe(
      'Parking recommendations are not available right now. Wait 59 minutes before trying again.',
    );
  });

  it('says the wait once for every catalogued code, in both languages', () => {
    for (const [language, wait, instruction] of [
      ['en', 'Wait 2 seconds before trying again.', /\btry again\b|\bwait\b/i],
      ['tr', '2 saniye bekleyip yeniden deneyin.', /deneyin|bekleyin|bekleyip/i],
    ] as const) {
      const translate = i18n.getFixedT(language);
      for (const code of CATALOGUED) {
        const message = describeLocalizedApiError(limited(503, code, 2_000), translate).message;
        expect(message.endsWith(wait), `${language} ${code}: ${message}`).toBe(true);
        if (KEPT_WHOLE.includes(code)) {
          // A closing sentence that says more than "try again" stays whole, whatever the wait.
          expect(message, `${language} ${code}`).toBe(`${API_ERROR_CATALOGUE[code][language]} ${wait}`);
        } else {
          expect(message.slice(0, -wait.length), `${language} ${code}: ${message}`).not.toMatch(instruction);
        }
      }
    }
    expect(describeLocalizedApiError(limited(503, 'ACCOUNT_SETUP_PENDING', 2_000), t).message).toBe(
      'Your account is being prepared. Wait 2 seconds before trying again.',
    );
    expect(describeLocalizedApiError(limited(503, 'ACCOUNT_SETUP_PENDING', 2_000), i18n.getFixedT('tr')).message).toBe(
      'Hesabınız hazırlanıyor. 2 saniye bekleyip yeniden deneyin.',
    );
  });

  it('adds nothing without a wait, or for other statuses', () => {
    expect(describeLocalizedApiError(limited(429, '', undefined), t).message).toBe(t('errors:common.rateLimited'));
    expect(describeLocalizedApiError(limited(404, '', 30_000), t).message).toBe(t('errors:common.notFound'));
  });
});
