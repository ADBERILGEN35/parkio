import i18n from 'i18next';
import type { ParkioLocale } from '@parkio/types';
import { INTL_LOCALE } from '@/i18n/config';

/**
 * Until when cancelling a parking record takes its claim back and reopens the spot (D-H3), as a time
 * of day, while that is still ahead of `now`; null once it is over or when it was never possible.
 */
export function claimUndoTime(until: string | null | undefined, now: number): string | null {
  const end = until ? Date.parse(until) : Number.NaN;
  if (!Number.isFinite(end) || end <= now) return null;
  return new Date(end).toLocaleTimeString(INTL_LOCALE[i18n.language as ParkioLocale], {
    hour: '2-digit',
    minute: '2-digit',
  });
}
