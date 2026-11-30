import { ParkioApiError, toParkioError } from '@parkio/api-client';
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
      tr['auth.login.invalid'],
    );
    expect(describeApiError(apiError(409, 'ALREADY_VERIFIED'), t).message).toBe(
      tr['spot.verify.duplicate'],
    );
    expect(describeApiError(apiError(409, 'OWNER_CANNOT_CLAIM'), t).message).toBe(
      tr['spot.claim.own'],
    );
    expect(describeApiError(apiError(409, 'MEDIA_NOT_READY'), t).message).toBe(
      tr['share.mediaNotReady'],
    );
    expect(describeApiError(apiError(422, 'ILLEGAL_SPOT_REJECTED'), t).message).toBe(
      tr['share.illegalRejected'],
    );
  });

  it('describes a spent or expired verification link without the backend text', () => {
    const described = describeApiError(
      apiError(400, 'INVALID_VERIFICATION_TOKEN', 'Email verification token is invalid or expired.'),
      t,
    );
    expect(described.message).toBe(tr['auth.verify.linkInvalid']);
    expect(described.traceId).toBe('trc_123');
  });

  // #670: auth-service answers USER_NOT_ACTIVE (login, refresh, change password), the gateway
  // ACCOUNT_NOT_ACTIVE. Neither shows the backend's English text.
  it.each([
    ['USER_NOT_ACTIVE', 'Account is not active.'],
    ['ACCOUNT_NOT_ACTIVE', 'Your account is not active.'],
  ])('describes 403 %s as the suspended account, not the backend text', (code, message) => {
    const described = describeApiError(
      toParkioError(403, { code, message, traceId: 'trc_403', timestamp: new Date().toISOString() }),
      t,
    );
    expect(described.message).toBe(tr['auth.suspended.title']);
    expect(described.code).toBe(code);
    expect(described.traceId).toBe('trc_403');
  });

  // #688: the gateway's rate limiter answers 429 with an empty body on every route except the
  // parking session and claim routes, so the SDK sees UNKNOWN_ERROR without a trace id there.
  it.each([
    ['an empty body', ''],
    [
      'the parking RATE_LIMITED envelope',
      { code: 'RATE_LIMITED', message: 'Too many requests. Try again later.', traceId: 'trc_429', timestamp: new Date().toISOString() },
    ],
  ])('describes a 429 with %s as rate limiting, not as a network failure', (_label, body) => {
    const described = describeApiError(toParkioError(429, body), t);
    expect(described.message).toBe(tr['common.error.rateLimited']);
    expect(described.message).not.toBe(tr['common.error.network']);
  });

  it('describes the 72-byte password bound in the app language, not the backend text', () => {
    // CL-F36: register, reset and change-password return 400 PASSWORD_TOO_LONG.
    const described = describeApiError(
      apiError(400, 'PASSWORD_TOO_LONG', 'Password must be at most 72 bytes.'),
      t,
    );
    expect(described.message).toBe(tr['auth.passwordTooLong']);
  });

  it('keeps the trace id for support', () => {
    const described = describeApiError(apiError(500, 'SOMETHING_ELSE'), t);
    expect(described.traceId).toBe('trc_123');
  });

  it('treats an envelope-less UNKNOWN_ERROR as a network failure', () => {
    const described = describeApiError(apiError(500, 'UNKNOWN_ERROR', 'x', ''), t);
    expect(described.message).toBe(tr['common.error.network']);
  });

  it('falls back to the generic line for unknown errors', () => {
    expect(describeApiError(new Error('boom'), t).message).toBe(tr['common.error.generic']);
  });

  it('surfaces backend 4xx messages verbatim when the code is unknown', () => {
    const described = describeApiError(apiError(400, 'SOME_NEW_CODE', 'Çok özel bir mesaj'), t);
    expect(described.message).toBe('Çok özel bir mesaj');
  });
});
