import {
  municipalObservationAgeMs,
  municipalObservationTimestamp,
  type MunicipalOccupancyPresentationKind,
} from '@parkio/geo';
import type { MunicipalFacility } from '@parkio/types';
import { formatRelativeAgo } from '@/lib/format';

/**
 * "3 dk. önce" for an occupancy reading (#669): shown next to live, aging and stale
 * occupancy so the user sees how old the numbers, or the last reading, are. Static
 * inventory and invalid readings have no occupancy age; neither does a missing clock.
 */
export function municipalOccupancyAgeLabel(
  facility: MunicipalFacility,
  kind: MunicipalOccupancyPresentationKind,
  nowMs: number | undefined,
): string | null {
  if (nowMs === undefined) return null;
  if (kind !== 'live' && kind !== 'aging' && kind !== 'stale_live') return null;
  const observedAt = municipalObservationTimestamp(facility);
  if (observedAt == null || municipalObservationAgeMs(facility, nowMs) == null) return null;
  return formatRelativeAgo(observedAt, undefined, new Date(nowMs));
}
