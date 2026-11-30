import type { MunicipalOccupancyFreshness } from '@parkio/types';
import type { MunicipalOccupancyPresentationKind } from './municipalOccupancyPresentation';

/**
 * Presentation kind of an occupancy answer known only by its freshness and space count, such as
 * a recommendation candidate's `availability` (#679 review). It applies the rules of
 * `municipalOccupancyPresentationKind`: freshness wins over a retained number, so AGING reads as
 * aging, and STALE, UNAVAILABLE and INVALID never read as live.
 */
export function occupancyPresentationKind(
  freshness: MunicipalOccupancyFreshness | null | undefined,
  availableSpaces: number | null | undefined,
): MunicipalOccupancyPresentationKind {
  if (freshness === 'STALE') return 'stale_live';
  if (freshness === 'INVALID') return 'invalid';
  if (availableSpaces != null) {
    if (freshness === 'LIVE') return 'live';
    if (freshness === 'AGING') return 'aging';
  }
  return 'static';
}
