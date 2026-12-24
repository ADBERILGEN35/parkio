import {
  AccountNotActiveError,
  AccountNotVerifiedError,
  NetworkError,
  RateLimitError,
  ServerError,
  TimeoutError,
  UnauthorizedError,
  UserStatusUnavailableError,
  toParkioError,
} from '@parkio/api-client';
import { API_ERROR_CATALOGUE } from '@parkio/types';
import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { describeAuthError, isAnswerLost } from './error-messages';

function body(code: string) {
  return { code, message: 'Server message.', traceId: 'trace-test', timestamp: '2026-06-11T10:00:00Z' };
}

const SERVICE_UNAVAILABLE = {
  en: 'Service is temporarily unavailable. Please try again.',
  tr: 'Hizmet geçici olarak kullanılamıyor. Lütfen yeniden deneyin.',
};

const cases: [label: string, error: unknown, english: string, turkish: string][] = [
  [
    'a suspended account',
    new AccountNotActiveError(body('ACCOUNT_NOT_ACTIVE')),
    'Your account is suspended.',
    'Hesabınız askıya alındı.',
  ],
  [
    'an unverified account',
    new AccountNotVerifiedError(body('ACCOUNT_NOT_VERIFIED')),
    'Please verify your email before signing in.',
    'Giriş yapmadan önce e-postanızı doğrulayın.',
  ],
  [
    'a wrong password',
    new UnauthorizedError(body('INVALID_CREDENTIALS')),
    'Invalid email or password.',
    'E-posta veya şifre hatalı.',
  ],
  [
    'a rate limit',
    new RateLimitError(body('RATE_LIMITED')),
    'Too many attempts. Please wait a moment and try again.',
    'Çok fazla deneme yapıldı. Lütfen bir süre bekleyip yeniden deneyin.',
  ],
  [
    'an unavailable user status',
    new UserStatusUnavailableError(body('USER_STATUS_UNAVAILABLE')),
    SERVICE_UNAVAILABLE.en,
    SERVICE_UNAVAILABLE.tr,
  ],
  [
    'a server error with a code outside the catalogue',
    new ServerError(502, body('NOT_A_CATALOGUED_CODE')),
    SERVICE_UNAVAILABLE.en,
    SERVICE_UNAVAILABLE.tr,
  ],
  // #674: a catalogued code takes its catalogue message whatever the status, as in every renderer.
  [
    'a server error with a catalogued code',
    new ServerError(500, body('INTERNAL_ERROR')),
    API_ERROR_CATALOGUE.INTERNAL_ERROR.en,
    API_ERROR_CATALOGUE.INTERNAL_ERROR.tr,
  ],
];

describe('describeAuthError', () => {
  it.each(cases)('describes %s in English', (_label, error, english) => {
    expect(describeAuthError(error, 'Fallback.', i18n.getFixedT('en'))).toEqual({
      message: english,
      traceId: 'trace-test',
    });
  });

  it.each(cases)('describes %s in Turkish', (_label, error, _english, turkish) => {
    expect(describeAuthError(error, 'Fallback.', i18n.getFixedT('tr'))).toEqual({
      message: turkish,
      traceId: 'trace-test',
    });
  });

  // #674: the auth forms took a backend's English message for any code they did not map (AUTH-09).
  it.each([
    [400, 'INVALID_RESET_TOKEN'],
    [409, 'EMAIL_ALREADY_EXISTS'],
    [403, 'REGISTRATION_CLOSED'],
    [403, 'REGISTRATION_INVITE_REQUIRED'],
    [403, 'REGISTRATION_INVITE_INVALID'],
    [400, 'WEAK_PASSWORD'],
    [400, 'VALIDATION_FAILED'],
    [403, 'USER_NOT_ACTIVE'],
  ] as const)('describes %i %s from the shared catalogue, not the backend text', (status, code) => {
    const described = describeAuthError(toParkioError(status, body(code)), 'Fallback.', i18n.getFixedT('tr'));

    expect(described.message).toBe(API_ERROR_CATALOGUE[code].tr);
    expect(described.traceId).toBe('trace-test');
  });

  it('returns the caller fallback, not the backend text, for a code outside the catalogue', () => {
    const described = describeAuthError(
      toParkioError(409, body('NOT_A_CATALOGUED_CODE')),
      'Fallback.',
      i18n.getFixedT('tr'),
    );

    expect(described).toEqual({ message: 'Fallback.', traceId: 'trace-test' });
  });

  it('says that the connection failed when a request never reached the server', () => {
    expect(describeAuthError(new NetworkError(), 'Fallback.', i18n.getFixedT('tr'))).toEqual({
      message: 'Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edip yeniden deneyin.',
    });
  });

  // The server may have done the work, so a timeout never blames the connection.
  it('says that the answer did not come in time, with the caller advice when there is one', () => {
    const t = i18n.getFixedT('tr');
    expect(describeAuthError(new TimeoutError(), 'Fallback.', t)).toEqual({
      message: 'Sunucudan zamanında yanıt gelmedi. Lütfen yeniden deneyin.',
    });
    expect(
      describeAuthError(new TimeoutError(), 'Fallback.', t, { timeoutMessage: t('errors:auth.timedOutMailMaySend') }),
    ).toEqual({
      message:
        'Sunucudan zamanında yanıt gelmedi. İşlem tamamlanmış olabilir: e-postanızı kontrol edin veya biraz sonra yeniden deneyin.',
    });
  });

  it('returns the caller fallback for an error that is not an API error', () => {
    expect(describeAuthError(new Error('boom'), 'Fallback.', i18n.getFixedT('tr'))).toEqual({
      message: 'Fallback.',
    });
  });

  // #674: the same order as describeLocalizedApiError and mobile describeApiError: a catalogued
  // code first, then the status. The catalogue's 5xx messages say what failed.
  it('describes a catalogued 5xx code from the catalogue, not as an unavailable service', () => {
    const described = describeAuthError(
      toParkioError(503, body('EMAIL_DELIVERY_UNAVAILABLE')),
      'Fallback.',
      i18n.getFixedT('tr'),
    );

    expect(described.message).toBe(API_ERROR_CATALOGUE.EMAIL_DELIVERY_UNAVAILABLE.tr);
    expect(described.message).not.toBe(SERVICE_UNAVAILABLE.tr);
  });

  it('describes a 429 without a code as rate limiting', () => {
    // An empty 429 has no code (#688): one from another hop or an older gateway. The gateway's own
    // rate limiter answers RATE_LIMITED since #733, which the catalogue maps.
    expect(describeAuthError(toParkioError(429, ''), 'Fallback.', i18n.getFixedT('tr'))).toEqual({
      message: 'Çok fazla deneme yapıldı. Lütfen bir süre bekleyip yeniden deneyin.',
      traceId: undefined,
    });
  });
});

describe('an answer that never came', () => {
  const may = 'It may have gone through.';

  // The gateway writes one code for every 5xx of its own; a proxy's page has none.
  it.each([
    ['the 503 of the gateway', 503, body('SERVICE_UNAVAILABLE'), 'trace-test'],
    ['the 504 of the gateway', 504, body('SERVICE_UNAVAILABLE'), 'trace-test'],
    ['the page of a proxy', 502, '<html>Bad gateway</html>', undefined],
    ['an empty 504', 504, '', undefined],
  ])('leaves open whether it was done: %s', (_case, status, answer, traceId) => {
    const error = toParkioError(status, answer);

    expect(isAnswerLost(error)).toBe(true);
    expect(describeAuthError(error, 'Fallback.', i18n.getFixedT('en'), { timeoutMessage: may })).toEqual({
      message: may,
      traceId,
    });
  });

  it.each([
    ['a 503 with a reason of its own', 503, 'EMAIL_DELIVERY_UNAVAILABLE'],
    ['a failure inside the service', 500, 'INTERNAL_ERROR'],
    ['a refusal', 409, 'EMAIL_ALREADY_EXISTS'],
  ] as const)('is not what %s means', (_case, status, code) => {
    const error = toParkioError(status, body(code));

    expect(isAnswerLost(error)).toBe(false);
    expect(describeAuthError(error, 'Fallback.', i18n.getFixedT('en'), { timeoutMessage: may }).message).toBe(
      API_ERROR_CATALOGUE[code].en,
    );
  });

  it('counts a lost connection and a timeout too, and no failure of the page', () => {
    expect([new NetworkError(), new TimeoutError(), new Error('boom')].map(isAnswerLost)).toEqual([true, true, false]);
  });

  // Nothing was to be changed, so there is nothing to check.
  it('is an unavailable service to a page without advice of its own', () => {
    expect(
      describeAuthError(toParkioError(503, body('SERVICE_UNAVAILABLE')), 'Fallback.', i18n.getFixedT('en')).message,
    ).toBe(SERVICE_UNAVAILABLE.en);
  });
});

/** The server's `Retry-After` on a 429 or 503 is shown as a wait, never acted on by itself. */
describe('describeAuthError with a wait', () => {
  it('tells the user how long to wait before trying again', () => {
    const t = i18n.getFixedT('tr');
    const error = new RateLimitError(
      { code: '', message: 'Too many', traceId: 'trace-1', timestamp: '2026-11-30T10:00:00Z' },
      { retryAfterMs: 45_000 },
    );
    // The known wait replaces the vague "bir süre bekleyip" sentence instead of following it.
    expect(describeAuthError(error, 'fallback', t).message).toBe(
      'Çok fazla deneme yapıldı. 45 saniye bekleyip yeniden deneyin.',
    );
  });
});
