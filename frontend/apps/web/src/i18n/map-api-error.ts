import type { TFunction } from 'i18next';
import type { ParkioApiError } from '@parkio/api-client';
import { isParkioApiError } from '@parkio/api-client';
import { isCataloguedErrorCode } from '@parkio/types';

/**
 * The shared error catalogue's message for the error's code (#674), or null for a code outside it.
 * The catalogue maps every code the services and the gateway emit (`errors:code.*`).
 */
export function mapApiErrorCode(error: ParkioApiError, t: TFunction): string | null {
  return isCataloguedErrorCode(error.code) ? t(`errors:code.${error.code}`) : null;
}

/** i18next's `t`, or the narrower translator the auth forms pass. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** "4 dakika bekleyip yeniden deneyin." */
export function describeWait(seconds: number, t: TFunction | Translate): string {
  if (seconds < 60) return t('errors:common.retryInSeconds', { count: seconds });
  if (seconds < 3600) return t('errors:common.retryInMinutes', { count: Math.ceil(seconds / 60) });
  return t('errors:common.retryInHours', { count: Math.ceil(seconds / 3600) });
}

/**
 * How long the server asked to wait, as a sentence (`Retry-After` on a 429 or 503, which the gateway
 * sends), or null when it named no wait. The app does not retry on its own; the user is told when
 * trying again can work instead of a bare "try again".
 */
export function describeRetryWait(
  error: ParkioApiError,
  t: TFunction | Translate,
): string | null {
  if (error.status !== 429 && error.status !== 503) return null;
  const seconds = error.retryAfterSeconds;
  return seconds === undefined || seconds <= 0 ? null : describeWait(seconds, t);
}

/**
 * A closing sentence that only tells the user to wait or try again ("Please try again later.",
 * "Lütfen biraz bekleyin."). One that says more ("Please check the details and try again.",
 * "Refresh the page and try again.", "Please sign in again.") is kept whole.
 */
const RETRY_SENTENCE = /\s*\b(?:Please|Lütfen) (?![^.]*(?:check|kontrol))[^.]*(?:try again|wait|deneyin|bekleyin)[^.]*\.$/;

export const withoutRetrySentence = (message: string) => message.replace(RETRY_SENTENCE, '');

/**
 * The message with the wait the server asked for, if any. The wait replaces the message's own
 * closing instruction ("Please try again in a few seconds.", "Lütfen biraz bekleyin.") instead of
 * following it, so the user reads one instruction, not two, whatever the code.
 */
export function withRetryWait(
  message: string,
  error: ParkioApiError,
  t: TFunction | Translate,
): string {
  const wait = describeRetryWait(error, t);
  if (!wait) return message;
  const lead = withoutRetrySentence(message);
  return lead ? `${lead} ${wait}` : wait;
}

/**
 * A catalogued code first, whatever the status, then the status fallbacks: the same order as
 * describeAuthError and mobile describeApiError. A backend's English `message` is never shown.
 */
export function describeLocalizedApiError(
  error: unknown,
  t: TFunction,
  fallbackKey = 'errors:common.generic',
): { message: string; code?: string; traceId?: string } {
  if (isParkioApiError(error)) {
    const described = (message: string) => ({
      message: withRetryWait(message, error, t),
      code: error.code,
      traceId: error.traceId || undefined,
    });
    const mapped = mapApiErrorCode(error, t);
    if (mapped) return described(mapped);
    if (error.status === 401) return described(t('errors:common.sessionExpired'));
    if (error.status === 403) return described(t('errors:common.forbidden'));
    if (error.status === 404) return described(t('errors:common.notFound'));
    if (error.status === 429) return described(t('errors:common.rateLimited'));
    if (error.status >= 500) return described(t('errors:common.serviceUnavailable'));
    // A code outside the catalogue: the backend's message is English, so it is never shown.
    return described(t(fallbackKey));
  }
  return { message: t(fallbackKey) };
}
