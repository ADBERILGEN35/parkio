import {
  CancellationError,
  NetworkError,
  RateLimitError,
  TimeoutError,
  isParkioApiError,
} from '@parkio/api-client';
import { isCataloguedErrorCode } from '@parkio/types';
import type { Translator } from '@/i18n/LocaleProvider';

export interface FriendlyApiError {
  message: string;
  traceId: string | null;
  code: string | null;
}

/**
 * API error → human copy. A backend code takes its message from the shared error catalogue
 * (`apiError.<CODE>`, #674), which maps every code the services and the gateway emit, whatever the
 * status: the same order as web's describeAuthError and describeLocalizedApiError. Anything else
 * falls back to a generic line plus the trace id (the support handle). A backend's own `message`
 * is English, so it is never shown.
 */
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
  if (isParkioApiError(error)) {
    // Includes the gateway's ACCOUNT_NOT_ACTIVE and auth-service's USER_NOT_ACTIVE (#670).
    if (isCataloguedErrorCode(error.code)) {
      return { message: t(`apiError.${error.code}`), traceId: error.traceId || null, code: error.code };
    }
    // The gateway's rate limiter sends the RATE_LIMITED envelope (#733), caught above. A 429 without a
    // body (UNKNOWN_ERROR, no trace id), from another hop or an older gateway, comes here, before the
    // network heuristic below: it is rate limiting, not a lost server.
    if (error instanceof RateLimitError) {
      return { message: t('common.error.rateLimited'), traceId: error.traceId || null, code: error.code };
    }
    // Network-shaped failures surface as UNKNOWN_ERROR with no backend envelope
    // (axios error without a response → status 500 fallback, empty traceId).
    if (error.code === 'UNKNOWN_ERROR' && !error.traceId) {
      return { message: t('common.error.network'), traceId: null, code: error.code };
    }
    return { message: t('common.error.generic'), traceId: error.traceId || null, code: error.code };
  }
  if (error instanceof Error && error.message === 'Network Error') {
    return { message: t('common.error.network'), traceId: null, code: null };
  }
  return { message: t('common.error.generic'), traceId: null, code: null };
}

export function apiErrorCode(error: unknown): string | null {
  return isParkioApiError(error) ? error.code : null;
}
