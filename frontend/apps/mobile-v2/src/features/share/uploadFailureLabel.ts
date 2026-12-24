import { isCataloguedErrorCode } from '@parkio/types';
import type { Translator } from '@/i18n/LocaleProvider';
import { PHOTO_PACE_CODE, PHOTO_QUOTA_CODE } from './state/shareDraftStore';

const HOUR_MS = 60 * 60_000;

const minutesUntil = (retryAt: number, nowMs: number) => Math.max(1, Math.ceil((retryAt - nowMs) / 60_000));

/**
 * The daily-limit sentence with the wait the server gave: minutes below two hours (so 61 minutes
 * does not read "about 2 hours"), whole hours rounded up from two hours on.
 */
function quotaLabel(retryAt: number | null, t: Translator, nowMs: number): string {
  if (retryAt === null) return t('share.upload.quotaExceeded');
  const waitMs = Math.max(0, retryAt - nowMs);
  if (waitMs >= 2 * HOUR_MS) {
    return t('share.upload.quotaExceededHours', { hours: Math.ceil(waitMs / HOUR_MS) });
  }
  return t('share.upload.quotaExceededMinutes', { minutes: minutesUntil(retryAt, nowMs) });
}

/** What a failed photo upload says, by the code that refused it (null: any other failure). */
export function uploadFailureLabel(
  errorCode: string | null,
  retryAt: number | null,
  t: Translator,
  nowMs: number = Date.now(),
): string {
  if (errorCode === PHOTO_QUOTA_CODE) return quotaLabel(retryAt, t, nowMs);
  if (errorCode === PHOTO_PACE_CODE && retryAt !== null) {
    return t('share.upload.tooManyMinutes', { minutes: minutesUntil(retryAt, nowMs) });
  }
  if (errorCode === 'PROGRESSIVE_IMAGE_TOO_LARGE') return t('share.upload.progressiveTooLarge');
  if (errorCode && isCataloguedErrorCode(errorCode)) return t(`apiError.${errorCode}`);
  return t('share.upload.failed');
}
