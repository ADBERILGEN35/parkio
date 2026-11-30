import type { CandidateAvailability } from '@parkio/types';
import {
  municipalOccupancyPresentationKind,
  type MunicipalFreshnessClock,
  type MunicipalOccupancyPresentationKind,
} from './municipalOccupancyPresentation';

/**
 * Presentation kind of an occupancy answer that is not a facility, such as a recommendation
 * candidate's `availability` (#679 review). The answer is mapped onto the facility fields and
 * classified by `municipalOccupancyPresentationKind`, so the same rules hold: freshness wins over
 * a retained number, and STALE, UNAVAILABLE and INVALID never read as live.
 *
 * Pass the screen clock and the answer's receive time wherever the result is shown (#669): a
 * cached LIVE or AGING answer is then aged exactly as a facility is. parking-service sends a
 * municipal candidate's class as `freshness` and the facility's `lastUpdatedAt` as
 * `observationTimestamp` (`ParkingCandidateMapper`), which is the timestamp a facility ages by.
 */
export function occupancyPresentationKind(
  availability: Pick<CandidateAvailability, 'freshness' | 'availableSpaces' | 'observationTimestamp'> | null | undefined,
  clock?: MunicipalFreshnessClock,
): MunicipalOccupancyPresentationKind {
  return municipalOccupancyPresentationKind(
    {
      freshness: availability?.freshness ?? null,
      availabilityFreshness: null,
      availableSpaces: availability?.availableSpaces ?? null,
      lastUpdatedAt: availability?.observationTimestamp ?? null,
      availabilityObservationTimestamp: null,
    },
    clock,
  );
}
