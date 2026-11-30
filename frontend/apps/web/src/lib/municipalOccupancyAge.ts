import {
  municipalObservationAgeMs,
  municipalObservationTimestamp,
  type MunicipalFreshnessClock,
  type MunicipalOccupancyPresentationKind,
} from '@parkio/geo';
import type { MunicipalFacility } from '@parkio/types';
import { formatRelativeAgo } from '@/lib/format';

/**
 * "3 dk. önce" for an occupancy reading (#669): shown next to live, aging and stale
 * occupancy so the user sees how old the numbers, or the last reading, are. Static
 * inventory and invalid readings have no occupancy age; neither does a missing clock.
 * The age is the clock-skew-safe one from {@link municipalObservationAgeMs}.
 */
export function municipalOccupancyAgeLabel(
  facility: MunicipalFacility,
  kind: MunicipalOccupancyPresentationKind,
  clock: MunicipalFreshnessClock | undefined,
): string | null {
  if (clock === undefined) return null;
  if (kind !== 'live' && kind !== 'aging' && kind !== 'stale_live') return null;
  const observedAt = municipalObservationTimestamp(facility);
  const ageMs = municipalObservationAgeMs(facility, clock);
  if (observedAt == null || ageMs == null) return null;
  // Format the estimated age, not the raw device-clock difference.
  return formatRelativeAgo(observedAt, undefined, new Date(Date.parse(observedAt) + ageMs));
}
