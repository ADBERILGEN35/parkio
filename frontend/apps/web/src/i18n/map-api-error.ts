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
    const mapped = mapApiErrorCode(error, t);
    if (mapped) {
      return { message: mapped, code: error.code, traceId: error.traceId || undefined };
    }
    if (error.status === 401) {
      return { message: t('errors:common.sessionExpired'), code: error.code, traceId: error.traceId || undefined };
    }
    if (error.status === 403) {
      return { message: t('errors:common.forbidden'), code: error.code, traceId: error.traceId || undefined };
    }
    if (error.status === 404) {
      return { message: t('errors:common.notFound'), code: error.code, traceId: error.traceId || undefined };
    }
    if (error.status === 429) {
      return { message: t('errors:common.rateLimited'), code: error.code, traceId: error.traceId || undefined };
    }
    if (error.status >= 500) {
      return { message: t('errors:common.serviceUnavailable'), code: error.code, traceId: error.traceId || undefined };
    }
    // A code outside the catalogue: the backend's message is English, so it is never shown.
    return { message: t(fallbackKey), code: error.code, traceId: error.traceId || undefined };
  }
  return { message: t(fallbackKey) };
}
