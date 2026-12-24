import type { MunicipalFacility, PublicExploreFacility } from '@parkio/types';

/** How long the browser may keep the answer: `max-age=30, stale-while-revalidate=120`. */
const ANSWER_CACHE_MS = 150_000;

/**
 * The device time an Explore answer dates from. The browser's cache can hand over an answer built up
 * to {@link ANSWER_CACHE_MS} before `readAtMs`, so its figures are aged from the server's
 * `generatedAt` when that is earlier. A larger difference is a wrong device clock, not a longer
 * cache: it counts for no more than the cache can explain. Never later than `readAtMs`; a device
 * clock that is behind can still hide the time in the cache.
 */
export function publicExploreAnswerTime(readAtMs: number, generatedAt: string | null | undefined): number {
  const generatedMs = generatedAt ? Date.parse(generatedAt) : Number.NaN;
  if (!(readAtMs > 0) || !Number.isFinite(generatedMs)) return readAtMs;
  return Math.min(readAtMs, Math.max(generatedMs, readAtMs - ANSWER_CACHE_MS));
}

/**
 * Maps the anonymous public-explore DTO onto the canonical municipal facility
 * shape so product map/preview components can be reused without a parallel UI.
 * Does not invent fields the public contract omits.
 */
export function toMunicipalFacilityFromPublicExplore(
  facility: PublicExploreFacility,
): MunicipalFacility {
  return {
    id: facility.id,
    displayName: facility.displayName,
    operatorName: facility.operatorName,
    facilityType: facility.facilityType,
    addressText: facility.addressText,
    latitude: facility.latitude,
    longitude: facility.longitude,
    capacityTotal: facility.capacityTotal,
    availableSpaces: facility.availableSpaces,
    occupiedSpaces: null,
    freshness: facility.availabilityFreshness,
    attribution: facility.attribution,
    sourceLabel: facility.sourceLabel,
    lastUpdatedAt: facility.dataUpdatedAt,
    contributingSourceKeys: null,
    selectedFieldProvenanceSummary: null,
    registryConfidenceOrReviewStatus: null,
    availabilitySource: null,
    availabilityFreshness: facility.availabilityFreshness,
    availabilityObservationTimestamp: facility.dataUpdatedAt,
    accessClassification:
      (facility.accessClassification as MunicipalFacility['accessClassification']) ?? 'UNKNOWN',
    openState: facility.openState,
    sourceListDate: facility.sourceListDate,
    openingHours: facility.openingHours,
    openAroundTheClock: facility.openAroundTheClock,
    paid: facility.paid,
    firstFreeMinutes: facility.firstFreeMinutes,
  };
}
