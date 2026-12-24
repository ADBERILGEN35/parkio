import {
  CancellationError,
  NetworkError,
  RateLimitError,
  TimeoutError,
  isParkioApiError,
  type ParkioApiError,
} from '@parkio/api-client';
import { isCataloguedErrorCode } from '@parkio/types';
import type { Translator } from '@/i18n/LocaleProvider';
import { retryAfterMs } from './retryAfter';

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
  const described = describeWithoutWait(error, t);
  const wait = isParkioApiError(error) ? waitSentence(error, t) : null;
  return wait ? { ...described, message: `${described.message} ${wait}` } : described;
}

/** The daily upload limit says its wait in its own sentence. */
const OWN_WAIT_CODES = new Set(['MEDIA_QUOTA_EXCEEDED']);

/**
 * The wait a 429 or 503 asked for (`Retry-After`), in words; null when it named none or one too
 * short to be worth saying. Nothing retries by itself: the user decides when to try again.
 */
function waitSentence(error: ParkioApiError, t: Translator): string | null {
  if (error.status !== 429 && error.status !== 503) return null;
  if (OWN_WAIT_CODES.has(error.code)) return null;
  const waitMs = retryAfterMs(error);
  if (waitMs === null) return null;
  const seconds = Math.ceil(waitMs / 1000);
  if (seconds < 2) return null;
  if (seconds <= 90) return t('common.error.retryAfterSeconds', { seconds });
  const minutes = Math.ceil(seconds / 60);
  if (minutes <= 120) return t('common.error.retryAfterMinutes', { minutes });
  return t('common.error.retryAfterHours', { hours: Math.ceil(seconds / 3600) });
}

function describeWithoutWait(error: unknown, t: Translator): FriendlyApiError {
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
    // body (UNKNOWN_ERROR, no trace id), from another hop or an older gateway, comes here.
    if (error instanceof RateLimitError) {
      return { message: t('common.error.rateLimited'), traceId: error.traceId || null, code: error.code };
    }
    // An answer without an envelope, such as Caddy's empty 502 while the gateway restarts. It came
    // from the server (a request without an answer is a NetworkError), so the phone is online.
    if (error.code === 'UNKNOWN_ERROR' && !error.traceId && error.status >= 500) {
      return { message: t('apiError.SERVICE_UNAVAILABLE'), traceId: null, code: error.code };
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

/**
 * No answer arrived, or the gateway got none from the service behind it, so the server may have done
 * what it was asked for. A 503 with a code of its own was turned away before that.
 */
export function isLostAnswer(error: unknown): boolean {
  if (error instanceof TimeoutError || error instanceof NetworkError) return true;
  if (!isParkioApiError(error)) return false;
  return (
    error.status === 502 ||
    error.status === 504 ||
    (error.status === 503 && (error.code === 'SERVICE_UNAVAILABLE' || error.code === 'UNKNOWN_ERROR'))
  );
}
