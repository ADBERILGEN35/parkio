import { isWithdrawnByOwner, type PublicSpot } from '@parkio/types';
import type { Translator } from '@/i18n/LocaleProvider';

/** What a spot's state is called. One that its owner took back did not run out of time. */
export function spotStatusLabel(spot: Pick<PublicSpot, 'status' | 'endReason'>, t: Translator): string {
  return isWithdrawnByOwner(spot) ? t('spot.withdrawn') : t(`status.${spot.status}`);
}
