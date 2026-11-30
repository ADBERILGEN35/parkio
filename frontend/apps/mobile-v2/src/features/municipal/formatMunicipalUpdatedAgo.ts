import type { useT } from '@/i18n/LocaleProvider';
import { formatShortDuration } from '@/lib/time';

/** "Az önce güncellendi" / "16 dk önce güncellendi" for an occupancy reading. */
export function formatMunicipalUpdatedAgo(
  iso: string,
  now: number,
  locale: 'tr' | 'en',
  t: ReturnType<typeof useT>,
): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return '';
  const elapsed = Math.max(0, now - then);
  if (elapsed < 60_000) {
    return t('map.municipal.detail.updatedJustNow');
  }
  return t('map.municipal.detail.updatedAgo', {
    time: formatShortDuration(elapsed, locale),
  });
}
