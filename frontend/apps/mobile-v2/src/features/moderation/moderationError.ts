import { isParkioApiError } from '@parkio/api-client';
import type { Translator } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';

/**
 * Copy for a failed case or appeal resolution (#678); moderation-service's own messages are
 * English. `needsAdmin`: the request was an admin-only one (an appeal resolution, or an
 * `ADMIN_MODERATION_ACTIONS` case action), so its 403 FORBIDDEN means the caller lacks ADMIN.
 * Any other 403 FORBIDDEN means the caller lacks the moderator role.
 */
export function describeResolutionError(error: unknown, t: Translator, needsAdmin: boolean): string {
  if (isParkioApiError(error) && error.status === 403 && error.code === 'FORBIDDEN') {
    return needsAdmin ? t('mod.action.adminOnly') : t('mod.action.staffOnly');
  }
  return describeApiError(error, t).message;
}
