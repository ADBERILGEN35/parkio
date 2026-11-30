import type { useT } from '@/i18n/LocaleProvider';
import { formatShortDuration } from '@/lib/time';

/**
 * "Az önce güncellendi" / "16 dk önce güncellendi" for an occupancy reading of the given age
 * (the clock-skew-safe age from `municipalObservationAgeMs`).
 */
export function formatMunicipalUpdatedAgo(
  ageMs: number,
  locale: 'tr' | 'en',
  t: ReturnType<typeof useT>,
): string {
  if (ageMs < 60_000) {
    return t('map.municipal.detail.updatedJustNow');
  }
  return t('map.municipal.detail.updatedAgo', {
    time: formatShortDuration(ageMs, locale),
  });
}
