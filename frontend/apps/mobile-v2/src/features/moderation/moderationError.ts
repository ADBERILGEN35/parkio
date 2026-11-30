import { isParkioApiError } from '@parkio/api-client';
import type { Translator } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';

/**
 * Copy for a failed case or appeal resolution (#678). A 403 there means the caller lacks the
 * ADMIN role the action needs; moderation-service's own message for it is English.
 */
export function describeResolutionError(error: unknown, t: Translator): string {
  if (isParkioApiError(error) && error.status === 403) {
    return t('mod.action.adminOnly');
  }
  return describeApiError(error, t).message;
}
