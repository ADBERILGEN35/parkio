import { NetworkError, RateLimitError, TimeoutError, isParkioApiError } from '@parkio/api-client';
import { isCataloguedErrorCode, type ApiError } from '@parkio/types';
import { withRetryWait } from '@/i18n/map-api-error';

export interface FriendlyError {
  message: string;
  traceId?: string;
  fieldErrors?: ApiError['fieldErrors'];
}

/** i18next-compatible translator for auth API error mapping. */
export type AuthErrorTranslate = (key: string, options?: Record<string, unknown>) => string;

/**
 * Maps API errors from auth form submissions to user-friendly messages,
 * preserving traceId and validation fieldErrors for display.
 *
 * The message comes from the shared error catalogue (#674), which maps every code the services
 * and the gateway emit; a backend's English `message` is never shown.
 *
 * `t` is required: pass the one from useTranslation([..., 'errors']) so the
 * messages follow the active locale. An English-only fallback once made the
 * change-password errors English in every locale (#643).
 */
/** The request got no answer: offline, a dropped connection or a timeout. */
export function isConnectionFailure(error: unknown): boolean {
  return error instanceof NetworkError || error instanceof TimeoutError;
}

export interface DescribeAuthErrorOptions {
  /**
   * For a timeout, where the server may have done the work: what the user should check before
   * repeating it. Defaults to a plain "try again", for requests that change nothing.
   */
  readonly timeoutMessage?: string;
}

export function describeAuthError(
  error: unknown,
  fallback: string,
  t: AuthErrorTranslate,
  options: DescribeAuthErrorOptions = {},
): FriendlyError {
  if (error instanceof TimeoutError) {
    return { message: options.timeoutMessage ?? t('errors:auth.timedOut') };
  }
  // The request never reached the server: the user's connection is what to check.
  if (error instanceof NetworkError) {
    return { message: t('errors:auth.connectionFailed') };
  }
  if (!isParkioApiError(error)) {
    return { message: fallback };
  }
  const traceId = error.traceId || undefined;
  // A catalogued code first, whatever the status, as in describeLocalizedApiError and mobile
  // describeApiError: the catalogue's 5xx messages say what failed ("E-posta şu anda gönderilemiyor").
  if (isCataloguedErrorCode(error.code)) {
    return {
      message: withRetryWait(t(`errors:code.${error.code}`), error, t),
      traceId,
      fieldErrors: error.fieldErrors,
    };
  }
  // A 5xx without a catalogued code (a proxy's 502, say) gives the user nothing to act on.
  if (error.status >= 500) {
    return { message: withRetryWait(t('errors:auth.serviceUnavailable'), error, t), traceId };
  }
  // A 429 without a catalogued code, such as an empty one from another hop or an older gateway.
  // The gateway's own rate limiter answers RATE_LIMITED on every route (#733), mapped above.
  if (error instanceof RateLimitError) {
    return { message: withRetryWait(t('errors:auth.rateLimited'), error, t), traceId };
  }
  return { message: fallback, traceId, fieldErrors: error.fieldErrors };
}
