import type { MunicipalFacility, MunicipalOccupancyFreshness } from '@parkio/types';

/** User-facing occupancy presentation class — never expose internal freshness enums raw. */
export type MunicipalOccupancyPresentationKind =
  | 'live'
  | 'aging'
  | 'stale_live'
  | 'static'
  | 'invalid';

/**
 * The fields the occupancy presentation reads. A facility has them; an answer that is not a
 * facility, such as a recommendation candidate's availability, maps onto them
 * (`occupancyPresentationKind`), so both are classified and aged the same way.
 */
export type MunicipalOccupancyFields = Pick<
  MunicipalFacility,
  | 'freshness'
  | 'availabilityFreshness'
  | 'availableSpaces'
  | 'lastUpdatedAt'
  | 'availabilityObservationTimestamp'
  | 'openState'
>;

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
 * The server classifies freshness once per request (`OccupancyFreshnessPolicy`) with bounds it
 * reads per source from `municipal_data_sources`, adding the source's own `sourceAgeSeconds`.
 * The client copies the bounds of the two sources that publish live occupancy today: İZUM (V28)
 * and İSPARK (V34), both 300 s / 900 s, and neither sends a source age (their normalizers keep
 * fetch-time provenance, so `source_observed_at` is NULL). If a live source gets other bounds or
 * starts sending a source age, these constants no longer match it.
 *
 * A cached answer keeps the class it had when it arrived, so a tab left open, or a device whose
 * refetches fail, would keep calling it live. Clients re-age it with these bounds; they never
 * upgrade it.
 */
export const MUNICIPAL_LIVE_AGING_AFTER_MS = 300_000;
export const MUNICIPAL_LIVE_STALE_AFTER_MS = 900_000;

/**
 * Device-clock anchors for aging a cached answer: `nowMs` is the device time now, and
 * `receivedAtMs` the device time the response that is shown arrived. For placeholder data that is
 * the earlier answer's receive time, not the placeholder query's `dataUpdatedAt` (0); with 0 the
 * age falls back to the device clock alone.
 */
export interface MunicipalFreshnessClock {
  nowMs: number;
  receivedAtMs: number;
}

/** Age range `[lo, hi)` that the server's class implies when it answered. */
const CLASS_AGE_RANGE_MS: Partial<Record<MunicipalOccupancyFreshness, readonly [number, number]>> = {
  LIVE: [0, MUNICIPAL_LIVE_AGING_AFTER_MS],
  AGING: [MUNICIPAL_LIVE_AGING_AFTER_MS, MUNICIPAL_LIVE_STALE_AFTER_MS],
  STALE: [MUNICIPAL_LIVE_STALE_AFTER_MS, Number.POSITIVE_INFINITY],
};

function effectiveFreshness(facility: MunicipalOccupancyFields): MunicipalOccupancyFreshness | null {
  return facility.availabilityFreshness ?? facility.freshness;
}

/** When the published occupancy was observed: the availability timestamp, else lastUpdatedAt. */
export function municipalObservationTimestamp(facility: MunicipalOccupancyFields): string | null {
  return facility.availabilityObservationTimestamp ?? facility.lastUpdatedAt ?? null;
}

/**
 * Age of the published observation now, in milliseconds, or null when the facility has no usable
 * timestamp.
 *
 * The device clock may be off from the server's, so the device-clock age (now minus the server's
 * timestamp) is clamped to the range the server's class implied on receipt, shifted by the time
 * elapsed since: LIVE `[0, 300 s)`, AGING `[300 s, 900 s)`, STALE `[900 s, ∞)`. With synced clocks
 * nothing changes; with skew, a transition moves by at most one class width, and a clock that is
 * behind still ages on elapsed time.
 */
export function municipalObservationAgeMs(
  facility: MunicipalOccupancyFields,
  clock: MunicipalFreshnessClock,
): number | null {
  const timestamp = municipalObservationTimestamp(facility);
  if (timestamp == null) return null;
  const observedMs = Date.parse(timestamp);
  if (!Number.isFinite(observedMs)) return null;
  const deviceAgeMs = clock.nowMs - observedMs;
  const freshness = effectiveFreshness(facility);
  const range = freshness ? CLASS_AGE_RANGE_MS[freshness] : undefined;
  if (!range) return Math.max(0, deviceAgeMs);
  // Without a receive time (placeholder data) the class cannot be shifted by elapsed time, so it
  // only sets a floor: the answer can age on the device clock but is never held inside its class.
  if (!(clock.receivedAtMs > 0)) return Math.max(deviceAgeMs, range[0]);
  const elapsedMs = Math.max(0, clock.nowMs - clock.receivedAtMs);
  const lowMs = range[0] + elapsedMs;
  const highMs = range[1] + elapsedMs;
  return Math.min(Math.max(deviceAgeMs, lowMs), highMs - 1);
}

/**
 * Whether the city calls the car park closed now. The server says so on a reading younger than
 * {@link MUNICIPAL_LIVE_STALE_AFTER_MS}; with a clock that word ends when the reading reaches that age,
 * so an open tab does not keep a car park closed that opened in the meantime.
 */
export function municipalClosedNow(
  facility: MunicipalOccupancyFields,
  clock?: MunicipalFreshnessClock,
): boolean {
  if (facility.openState !== 'CLOSED') return false;
  if (clock === undefined) return true;
  const observedMs = Date.parse(municipalObservationTimestamp(facility) ?? '');
  const ageOnReceiptMs = clock.receivedAtMs - observedMs;
  // A device clock that gives the reading another age than the server can have is off: count from the receipt.
  const clockFits = ageOnReceiptMs >= 0 && ageOnReceiptMs < MUNICIPAL_LIVE_STALE_AFTER_MS;
  const sinceMs = clock.receivedAtMs > 0 && !clockFits ? clock.receivedAtMs : observedMs;
  return clock.nowMs - sinceMs < MUNICIPAL_LIVE_STALE_AFTER_MS;
}

function agedLiveKind(
  kind: 'live' | 'aging',
  facility: MunicipalOccupancyFields,
  clock: MunicipalFreshnessClock | undefined,
): MunicipalOccupancyPresentationKind {
  if (clock === undefined) return kind;
  const ageMs = municipalObservationAgeMs(facility, clock);
  // Live numbers whose age cannot be known are not presented as live.
  if (ageMs == null || ageMs >= MUNICIPAL_LIVE_STALE_AFTER_MS) return 'stale_live';
  if (ageMs >= MUNICIPAL_LIVE_AGING_AFTER_MS) return 'aging';
  return kind;
}

/**
 * Classify how a municipal facility's occupancy should be presented.
 * Freshness takes precedence over retained numeric values, for every provider.
 *
 * Pass the page or screen clock wherever the result is shown to a user: a cached LIVE or AGING
 * answer is then downgraded once its observation is older than
 * {@link MUNICIPAL_LIVE_AGING_AFTER_MS} / {@link MUNICIPAL_LIVE_STALE_AFTER_MS}
 * (see {@link municipalObservationAgeMs}). Without a clock the server's class is returned as is.
 */
export function municipalOccupancyPresentationKind(
  facility: MunicipalOccupancyFields,
  clock?: MunicipalFreshnessClock,
): MunicipalOccupancyPresentationKind {
  const freshness = effectiveFreshness(facility);
  // "Closed" on a reading that has become too old is an old reading like any other.
  if (freshness === 'STALE' || (facility.openState === 'CLOSED' && !municipalClosedNow(facility, clock))) {
    return 'stale_live';
  }
  if (freshness === 'INVALID') {
    return 'invalid';
  }
  if (facility.availableSpaces != null) {
    if (freshness === 'LIVE') return agedLiveKind('live', facility, clock);
    if (freshness === 'AGING') return agedLiveKind('aging', facility, clock);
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

/** Count facilities per presentation kind; pass the clock to count aged answers as aged. */
export function summarizeMunicipalOccupancy(
  facilities: readonly MunicipalFacility[],
  clock?: MunicipalFreshnessClock,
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
    switch (municipalOccupancyPresentationKind(facility, clock)) {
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
