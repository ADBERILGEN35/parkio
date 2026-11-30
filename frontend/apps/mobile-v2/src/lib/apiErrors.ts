import {
  AccountNotActiveError,
  CancellationError,
  NetworkError,
  RateLimitError,
  TimeoutError,
  isParkioApiError,
} from '@parkio/api-client';
import type { Translator } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';

/**
 * API error → human copy. Known backend codes map to specific strings; anything
 * else falls back to a generic line plus the trace id (the support handle).
 */
const CODE_TO_KEY: Record<string, TranslationKey> = {
  INVALID_CREDENTIALS: 'auth.login.invalid',
  ACCOUNT_NOT_VERIFIED: 'auth.login.notVerified',
  EMAIL_ALREADY_EXISTS: 'auth.register.emailTaken',
  EMAIL_ALREADY_REGISTERED: 'auth.register.emailTaken',
  INVALID_TOKEN: 'auth.reset.expired',
  // Spent on first use (CL-F35): also a second click on a link that already verified the account.
  INVALID_VERIFICATION_TOKEN: 'auth.verify.linkInvalid',
  TOKEN_EXPIRED: 'auth.reset.expired',
  INVALID_CURRENT_PASSWORD: 'profile.password.wrongCurrent',
  CURRENT_PASSWORD_MISMATCH: 'profile.password.wrongCurrent',
  // The auth service's 72-byte bound (CL-F36); the screens also check it before submit.
  PASSWORD_TOO_LONG: 'auth.passwordTooLong',
  ALREADY_VERIFIED: 'spot.verify.duplicate',
  OWNER_CANNOT_VERIFY: 'spot.verify.own',
  OWNER_CANNOT_CLAIM: 'spot.claim.own',
  SPOT_EXPIRED: 'spot.expired.body',
  SPOT_NOT_VERIFIABLE: 'spot.expired.body',
  SPOT_NOT_CLAIMABLE: 'spot.filled.body',
  DUPLICATE_REPORT: 'spot.report.duplicate',
  DUPLICATE_APPEAL: 'reports.appeal.duplicate',
  CASE_NOT_RESOLVED: 'reports.appeal.notResolved',
  MEDIA_NOT_READY: 'share.mediaNotReady',
  MEDIA_NOT_FOUND: 'share.mediaNotReady',
  ILLEGAL_SPOT_REJECTED: 'share.illegalRejected',
  SPOT_NOT_FOUND: 'spot.notFound',
};

export interface FriendlyApiError {
  message: string;
  traceId: string | null;
  code: string | null;
}

export function describeApiError(error: unknown, t: Translator): FriendlyApiError {
  if (error instanceof CancellationError) {
    // Aborted requests are silent — callers should not toast this.
    return { message: '', traceId: null, code: 'REQUEST_CANCELLED' };
  }
  if (error instanceof TimeoutError) {
    return { message: t('common.error.timeout'), traceId: null, code: 'TIMEOUT' };
  }
  if (error instanceof NetworkError) {
    return { message: t('common.error.network'), traceId: null, code: 'NETWORK_ERROR' };
  }
  if (error instanceof AccountNotActiveError) {
    // The gateway's ACCOUNT_NOT_ACTIVE and auth-service's USER_NOT_ACTIVE: the session is suspended.
    return { message: t('auth.suspended.title'), traceId: error.traceId || null, code: error.code };
  }
  if (isParkioApiError(error)) {
    const key = CODE_TO_KEY[error.code];
    if (key) {
      return { message: t(key), traceId: error.traceId || null, code: error.code };
    }
    // The gateway's rate limiter answers 429 without a body on most routes (UNKNOWN_ERROR, no trace
    // id), so this comes before the network heuristic below: it is rate limiting, not a lost server.
    if (error instanceof RateLimitError) {
      return { message: t('common.error.rateLimited'), traceId: error.traceId || null, code: error.code };
    }
    // Network-shaped failures surface as UNKNOWN_ERROR with no backend envelope
    // (axios error without a response → status 500 fallback, empty traceId).
    if (error.code === 'UNKNOWN_ERROR' && !error.traceId) {
      return { message: t('common.error.network'), traceId: null, code: error.code };
    }
    const backendMessage = typeof error.message === 'string' ? error.message.trim() : '';
    return {
      // Backend messages are already user-safe per the error envelope contract,
      // but prefer our localized generic line unless the code was recognized.
      message: backendMessage.length > 0 && error.status < 500 ? backendMessage : t('common.error.generic'),
      traceId: error.traceId || null,
      code: error.code,
    };
  }
  if (error instanceof Error && error.message === 'Network Error') {
    return { message: t('common.error.network'), traceId: null, code: null };
  }
  return { message: t('common.error.generic'), traceId: null, code: null };
}

export function apiErrorCode(error: unknown): string | null {
  return isParkioApiError(error) ? error.code : null;
}
