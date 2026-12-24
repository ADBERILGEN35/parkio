import { AccountNotActiveError, NetworkError, ParkioApiError, toParkioError } from '@parkio/api-client';
import { API_ERROR_CATALOGUE, type CataloguedErrorCode } from '@parkio/types';
import { tr } from '@/i18n/translations';
import { interpolate } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { describeApiError } from '../apiErrors';

const t = (key: TranslationKey, params?: Record<string, string | number>) =>
  interpolate(tr[key], params);

function apiError(status: number, code: string, message = 'backend message', traceId = 'trc_123') {
  return new ParkioApiError(status, { code, message, traceId, timestamp: new Date().toISOString() });
}

describe('describeApiError', () => {
  it('maps known backend codes to localized copy', () => {
    expect(describeApiError(apiError(401, 'INVALID_CREDENTIALS'), t).message).toBe(
      tr['apiError.INVALID_CREDENTIALS'],
    );
    expect(describeApiError(apiError(409, 'ALREADY_VERIFIED'), t).message).toBe(
      tr['apiError.ALREADY_VERIFIED'],
    );
    expect(describeApiError(apiError(409, 'OWNER_CANNOT_CLAIM'), t).message).toBe(
      tr['apiError.OWNER_CANNOT_CLAIM'],
    );
    expect(describeApiError(apiError(409, 'MEDIA_NOT_READY'), t).message).toBe(
      tr['apiError.MEDIA_NOT_READY'],
    );
    expect(describeApiError(apiError(422, 'ILLEGAL_SPOT_REJECTED'), t).message).toBe(
      tr['apiError.ILLEGAL_SPOT_REJECTED'],
    );
  });

  it('describes a spent or expired verification link without the backend text', () => {
    const described = describeApiError(
      apiError(400, 'INVALID_VERIFICATION_TOKEN', 'Email verification token is invalid or expired.'),
      t,
    );
    expect(described.message).toBe(tr['apiError.INVALID_VERIFICATION_TOKEN']);
    expect(described.traceId).toBe('trc_123');
  });

  // #670: auth-service answers USER_NOT_ACTIVE (login, refresh, change password), the gateway
  // ACCOUNT_NOT_ACTIVE. Neither shows the backend's English text; both take the catalogue's
  // suspended-account message (#674).
  it.each([
    ['USER_NOT_ACTIVE', 'Account is not active.'],
    ['ACCOUNT_NOT_ACTIVE', 'Your account is not active.'],
  ] as const)('describes 403 %s as the suspended account, not the backend text', (code, message) => {
    const error = toParkioError(403, { code, message, traceId: 'trc_403', timestamp: new Date().toISOString() });
    expect(error).toBeInstanceOf(AccountNotActiveError);
    const described = describeApiError(error, t);
    expect(described.message).toBe(API_ERROR_CATALOGUE[code].tr);
    expect(described.message).not.toBe(message);
    expect(described.code).toBe(code);
    expect(described.traceId).toBe('trc_403');
  });

  // #733: the gateway's rate limiter answers 429 with the RATE_LIMITED envelope and the request's
  // trace id on every route. A 429 without a body (#688), from another hop or an older gateway, is
  // UNKNOWN_ERROR without a trace id, and is rate limiting too.
  it.each([
    ['an empty body', '', null],
    [
      "the gateway's RATE_LIMITED envelope",
      { code: 'RATE_LIMITED', message: 'Too many requests. Try again later.', traceId: 'trc_429', timestamp: new Date().toISOString() },
      'trc_429',
    ],
  ])('describes a 429 with %s as rate limiting, not as a network failure', (_label, body, traceId) => {
    const described = describeApiError(toParkioError(429, body), t);
    expect(described.message).toBe(tr['common.error.rateLimited']);
    expect(described.message).not.toBe(tr['common.error.network']);
    expect(described.traceId).toBe(traceId);
  });

  it('describes the 72-byte password bound in the app language, not the backend text', () => {
    // CL-F36: register, reset and change-password return 400 PASSWORD_TOO_LONG.
    const described = describeApiError(
      apiError(400, 'PASSWORD_TOO_LONG', 'Password must be at most 72 bytes.'),
      t,
    );
    expect(described.message).toBe(tr['apiError.PASSWORD_TOO_LONG']);
  });

  it('keeps the trace id for support', () => {
    const described = describeApiError(apiError(500, 'SOMETHING_ELSE'), t);
    expect(described.traceId).toBe('trc_123');
  });

  // CT-5: an answer did arrive (a request without one is a NetworkError), so the phone is online.
  // Caddy's 502 while the gateway restarts has no body.
  it.each([500, 502, 503, 504])('describes a %i without a body as the service being away', (status) => {
    const described = describeApiError(toParkioError(status, ''), t);
    expect(described.message).toBe(tr['apiError.SERVICE_UNAVAILABLE']);
    expect(described.traceId).toBeNull();
  });

  it('describes a 4xx without a body with the generic line, not as a lost connection', () => {
    expect(describeApiError(toParkioError(413, ''), t).message).toBe(tr['common.error.generic']);
  });

  it('still describes a request without an answer as a lost connection', () => {
    expect(describeApiError(new NetworkError('offline'), t).message).toBe(tr['common.error.network']);
  });

  it('falls back to the generic line for unknown errors', () => {
    expect(describeApiError(new Error('boom'), t).message).toBe(tr['common.error.generic']);
  });

  // #674: a backend's message is English, so a code outside the catalogue gets the generic line.
  it('never shows a backend message, even for a code outside the catalogue', () => {
    const described = describeApiError(apiError(400, 'SOME_NEW_CODE', 'Backend English text.'), t);
    expect(described.message).toBe(tr['common.error.generic']);
    expect(described.code).toBe('SOME_NEW_CODE');
  });
});

/**
 * #674: mobile takes its messages from the shared catalogue, which maps every code the services
 * and the gateway emit. It mapped codes no service emits (EMAIL_ALREADY_REGISTERED, TOKEN_EXPIRED,
 * INVALID_CURRENT_PASSWORD, CURRENT_PASSWORD_MISMATCH) and showed raw English for many that are.
 */
describe('describeApiError with the shared error catalogue', () => {
  it('shows the catalogue message for every emitted code', () => {
    for (const code of Object.keys(API_ERROR_CATALOGUE) as CataloguedErrorCode[]) {
      expect({ code, message: describeApiError(apiError(400, code, 'Backend English text.'), t).message }).toEqual({
        code,
        message: API_ERROR_CATALOGUE[code].tr,
      });
    }
  });

  it.each([
    [400, 'INVALID_RESET_TOKEN'],
    [409, 'EMAIL_ALREADY_EXISTS'],
    [403, 'REGISTRATION_CLOSED'],
    [403, 'REGISTRATION_INVITE_REQUIRED'],
    [403, 'REGISTRATION_INVITE_INVALID'],
    [400, 'WEAK_PASSWORD'],
    [400, 'VALIDATION_FAILED'],
  ] as const)('describes %i %s in Turkish, not in the backend English', (status, code) => {
    const described = describeApiError(apiError(status, code, 'Backend English text.'), t);
    expect(described.message).toBe(API_ERROR_CATALOGUE[code].tr);
  });

  it('reads the gateway INVALID_TOKEN as an expired session, not as an invalid link', () => {
    const described = describeApiError(apiError(401, 'INVALID_TOKEN', 'Invalid token.'), t);
    expect(described.message).toBe(API_ERROR_CATALOGUE.INVALID_TOKEN.tr);
    expect(described.message).not.toBe(API_ERROR_CATALOGUE.INVALID_RESET_TOKEN.tr);
  });

  // The order every renderer uses: a catalogued code first, whatever the status, then the fallback.
  it('describes a catalogued 5xx code from the catalogue', () => {
    const described = describeApiError(apiError(503, 'MEDIA_SCAN_UNAVAILABLE', 'Scanner down.'), t);
    expect(described.message).toBe(API_ERROR_CATALOGUE.MEDIA_SCAN_UNAVAILABLE.tr);
    expect(described.traceId).toBe('trc_123');
  });

  it('describes a 5xx with a code outside the catalogue with the generic line', () => {
    const described = describeApiError(apiError(500, 'NOT_A_CATALOGUED_CODE', 'Backend English text.'), t);
    expect(described.message).toBe(tr['common.error.generic']);
  });
});

describe('describeApiError with the wait the server asked for', () => {
  function waiting(status: number, code: string, retryAfterSeconds: number) {
    return toParkioError(
      status,
      { code, message: 'backend message', traceId: 'trc_9', timestamp: new Date().toISOString() },
      { retryAfterMs: retryAfterSeconds * 1000 },
    );
  }

  it('names the wait of a 429 in seconds', () => {
    expect(describeApiError(waiting(429, 'RATE_LIMITED', 30), t).message).toBe(
      `${API_ERROR_CATALOGUE.RATE_LIMITED.tr} Yaklaşık 30 saniye sonra yeniden deneyebilirsiniz.`,
    );
  });

  it('names a longer wait of a 503 in minutes, then in hours', () => {
    expect(describeApiError(waiting(503, 'SERVICE_UNAVAILABLE', 150), t).message).toBe(
      `${API_ERROR_CATALOGUE.SERVICE_UNAVAILABLE.tr} Yaklaşık 3 dakika sonra yeniden deneyebilirsiniz.`,
    );
    expect(describeApiError(waiting(503, 'SERVICE_UNAVAILABLE', 3 * 3600 + 1), t).message).toBe(
      `${API_ERROR_CATALOGUE.SERVICE_UNAVAILABLE.tr} Yaklaşık 4 saat sonra yeniden deneyebilirsiniz.`,
    );
  });

  it('adds the wait to a 429 without a body too', () => {
    expect(describeApiError(waiting(429, 'UNKNOWN_ERROR', 45), t).message).toBe(
      `${tr['common.error.rateLimited']} Yaklaşık 45 saniye sonra yeniden deneyebilirsiniz.`,
    );
  });

  it('says nothing more without a wait, for a wait too short to name, or for other answers', () => {
    expect(describeApiError(apiError(429, 'RATE_LIMITED'), t).message).toBe(API_ERROR_CATALOGUE.RATE_LIMITED.tr);
    expect(describeApiError(waiting(429, 'RATE_LIMITED', 1), t).message).toBe(API_ERROR_CATALOGUE.RATE_LIMITED.tr);
    expect(describeApiError(waiting(500, 'NOT_A_CATALOGUED_CODE', 30), t).message).toBe(tr['common.error.generic']);
  });

  it('names no time for a wait of a day or more, which the client cannot tell apart', () => {
    expect(describeApiError(waiting(503, 'SERVICE_UNAVAILABLE', 10 * 24 * 3600), t).message).toBe(
      API_ERROR_CATALOGUE.SERVICE_UNAVAILABLE.tr,
    );
    expect(describeApiError(waiting(503, 'SERVICE_UNAVAILABLE', 23 * 3600), t).message).toBe(
      `${API_ERROR_CATALOGUE.SERVICE_UNAVAILABLE.tr} Yaklaşık 23 saat sonra yeniden deneyebilirsiniz.`,
    );
  });

  // Only the upload flow meets this code, and it says the wait in its own sentence
  // (uploadFailureLabel); anywhere else the catalogue sentence stands alone, with no second wait.
  it('adds no wait to the daily upload limit', () => {
    expect(describeApiError(waiting(429, 'MEDIA_QUOTA_EXCEEDED', 600), t).message).toBe(
      API_ERROR_CATALOGUE.MEDIA_QUOTA_EXCEEDED.tr,
    );
  });
});
