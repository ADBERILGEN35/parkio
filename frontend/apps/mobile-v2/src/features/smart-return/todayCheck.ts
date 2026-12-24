import type { SmartReturnSettings } from '@parkio/types';
import type { Translator } from '@/i18n/LocaleProvider';
import { formatClock } from '@/lib/time';

/** Later than this after the planned return, the server ends the check without looking (FL-7). */
const LATE_CHECK_MS = 60 * 60_000;

/**
 * What today's check will do, or what it found (PG-12). The server sends a notice only for a free
 * place, so "nothing was free" is told here and nowhere else.
 */
export function todayCheckText(settings: SmartReturnSettings, t: Translator): string {
  const checkedAt = settings.todayReturnCheckCompletedAt;
  if (settings.todayStatus === 'RETURN_CHECK_IN_PROGRESS') {
    return t('smartReturn.today.checking');
  }
  if (!checkedAt) {
    return t('smartReturn.today.lead', { m: settings.reminderLeadMinutes });
  }
  const time = formatClock(checkedAt);
  if (settings.todayNotificationSentAt) {
    return t('smartReturn.today.notified', { time });
  }
  const plannedAt = Date.parse(settings.todayExpectedReturnAt ?? '');
  return Date.parse(checkedAt) - plannedAt > LATE_CHECK_MS
    ? t('smartReturn.today.checkMissed')
    : t('smartReturn.today.nothingFree', { time });
}
