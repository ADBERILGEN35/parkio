import type { MunicipalFacility, MunicipalOccupancyFreshness } from '@parkio/types';

/** User-facing occupancy presentation class — never expose internal freshness enums raw. */
export type MunicipalOccupancyPresentationKind =
  | 'live'
  | 'aging'
  | 'stale_live'
  | 'static'
  | 'invalid';

export interface MunicipalOccupancySummary {
  total: number;
  live: number;
  aging: number;
  staleLive: number;
  staticOnly: number;
  invalid: number;
}

/**
 * Client-side freshness bounds for published live occupancy (#669).
 *
 * The server classifies freshness once per request (`OccupancyFreshnessPolicy`): the
 * sources that publish live occupancy (İZUM and İSPARK) age after 300 s and go stale
 * after 900 s. A cached answer keeps the class it had when it arrived, so a tab left
 * open, or a device whose refetches fail, would keep calling it live. Clients re-age
 * it against the observation timestamp with these bounds; they never upgrade it.
 */
export const MUNICIPAL_LIVE_AGING_AFTER_MS = 300_000;
export const MUNICIPAL_LIVE_STALE_AFTER_MS = 900_000;

function effectiveFreshness(facility: MunicipalFacility): MunicipalOccupancyFreshness | null {
  return facility.availabilityFreshness ?? facility.freshness;
}

/** When the published occupancy was observed: the availability timestamp, else lastUpdatedAt. */
export function municipalObservationTimestamp(facility: MunicipalFacility): string | null {
  return facility.availabilityObservationTimestamp ?? facility.lastUpdatedAt ?? null;
}

/**
 * Age of the published observation at `nowMs`, in milliseconds, or null when the
 * facility has no usable timestamp. A timestamp ahead of the client clock counts as 0.
 */
export function municipalObservationAgeMs(
  facility: MunicipalFacility,
  nowMs: number,
): number | null {
  const timestamp = municipalObservationTimestamp(facility);
  if (timestamp == null) return null;
  const observedMs = Date.parse(timestamp);
  if (!Number.isFinite(observedMs)) return null;
  return Math.max(0, nowMs - observedMs);
}

function agedLiveKind(
  kind: 'live' | 'aging',
  facility: MunicipalFacility,
  nowMs: number | undefined,
): MunicipalOccupancyPresentationKind {
  if (nowMs === undefined) return kind;
  const ageMs = municipalObservationAgeMs(facility, nowMs);
  // Live numbers whose age cannot be known are not presented as live.
  if (ageMs == null || ageMs >= MUNICIPAL_LIVE_STALE_AFTER_MS) return 'stale_live';
  if (ageMs >= MUNICIPAL_LIVE_AGING_AFTER_MS) return 'aging';
  return kind;
}

/**
 * Classify how a municipal facility's occupancy should be presented.
 * Freshness takes precedence over retained numeric values, for every provider.
 *
 * Pass the client clock as `nowMs` wherever the result is shown to a user: a cached
 * LIVE or AGING answer is then downgraded once its observation is older than
 * {@link MUNICIPAL_LIVE_AGING_AFTER_MS} / {@link MUNICIPAL_LIVE_STALE_AFTER_MS}.
 * Without `nowMs` the server's classification is returned as is.
 */
export function municipalOccupancyPresentationKind(
  facility: MunicipalFacility,
  nowMs?: number,
): MunicipalOccupancyPresentationKind {
  const freshness = effectiveFreshness(facility);
  if (freshness === 'STALE') {
    return 'stale_live';
  }
  if (freshness === 'INVALID') {
    return 'invalid';
  }
  if (facility.availableSpaces != null) {
    if (freshness === 'LIVE') return agedLiveKind('live', facility, nowMs);
    if (freshness === 'AGING') return agedLiveKind('aging', facility, nowMs);
  }
  return 'static';
}

/** i18n key under `map.municipal` for availability body copy. */
export function municipalAvailabilityCopyKey(
  kind: MunicipalOccupancyPresentationKind,
): string {
  switch (kind) {
    case 'live':
    case 'aging':
      return 'spacesAvailable';
    case 'stale_live':
      return 'availabilityStaleLive';
    case 'invalid':
      return 'availabilityInvalid';
    case 'static':
    default:
      return 'availabilityStatic';
  }
}

/** i18n key under `map.municipal.freshness` for badge/status copy. */
export function municipalFreshnessCopyKey(
  kind: MunicipalOccupancyPresentationKind,
): string {
  switch (kind) {
    case 'live':
      return 'live';
    case 'aging':
      return 'aging';
    case 'stale_live':
      return 'staleLive';
    case 'invalid':
      return 'invalid';
    case 'static':
    default:
      return 'static';
  }
}

/** Count facilities per presentation kind; pass `nowMs` to count aged answers as stale. */
export function summarizeMunicipalOccupancy(
  facilities: readonly MunicipalFacility[],
  nowMs?: number,
): MunicipalOccupancySummary {
  const summary: MunicipalOccupancySummary = {
    total: facilities.length,
    live: 0,
    aging: 0,
    staleLive: 0,
    staticOnly: 0,
    invalid: 0,
  };
  for (const facility of facilities) {
    switch (municipalOccupancyPresentationKind(facility, nowMs)) {
      case 'live':
        summary.live += 1;
        break;
      case 'aging':
        summary.aging += 1;
        break;
      case 'stale_live':
        summary.staleLive += 1;
        break;
      case 'invalid':
        summary.invalid += 1;
        break;
      case 'static':
      default:
        summary.staticOnly += 1;
        break;
    }
  }
  return summary;
}
