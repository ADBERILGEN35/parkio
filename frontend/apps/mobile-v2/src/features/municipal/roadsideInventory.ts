import {
  IZELMAN_ROADSIDE_SOURCE_LABEL,
  type MunicipalFacility,
  type RoadsideSegment,
} from '@parkio/types';

/** A street car park in the shape of a car park, so that map, list and card show both alike. */
export function toMunicipalFacilityFromRoadside(segment: RoadsideSegment): MunicipalFacility {
  return {
    id: segment.id,
    displayName: segment.displayName,
    operatorName: 'İZELMAN A.Ş.',
    facilityType: 'ON_STREET',
    addressText:
      segment.address?.trim() ||
      [segment.neighborhood, segment.district].filter(Boolean).join(', ') ||
      null,
    latitude: segment.latitude,
    longitude: segment.longitude,
    capacityTotal: segment.capacityTotal,
    availableSpaces: null,
    occupiedSpaces: null,
    freshness: 'UNAVAILABLE',
    attribution: segment.attribution?.trim() || 'İzmir Metropolitan Municipality / İZELMAN A.Ş.',
    sourceLabel: IZELMAN_ROADSIDE_SOURCE_LABEL,
    // Nobody reads a street: an older server sends the time of its import, which is no reading.
    lastUpdatedAt: null,
    contributingSourceKeys: ['izelman-roadside-parking'],
    selectedFieldProvenanceSummary: null,
    registryConfidenceOrReviewStatus: null,
    availabilitySource: null,
    availabilityFreshness: 'UNAVAILABLE',
    availabilityObservationTimestamp: null,
    accessClassification: 'UNKNOWN',
    sourceListDate: segment.sourceListDate,
    openingHours: segment.openingHours,
    openAroundTheClock: segment.openAroundTheClock,
  };
}

/** The car parks of an answer and the streets beside them; without streets the same array. */
export function withRoadside(
  facilities: MunicipalFacility[],
  streets: readonly MunicipalFacility[],
): MunicipalFacility[] {
  const known = new Set(facilities.map((facility) => facility.id));
  const added = streets.filter((street) => !known.has(street.id));
  return added.length > 0 ? [...facilities, ...added] : facilities;
}

/**
 * Whether the page of this car park exists. A server from before `sourceListDate` answers "not found"
 * for the id of a street.
 */
export function hasFacilityDetailPage(
  facility: Pick<MunicipalFacility, 'sourceLabel' | 'sourceListDate'>,
): boolean {
  return (
    facility.sourceLabel !== IZELMAN_ROADSIDE_SOURCE_LABEL || facility.sourceListDate !== undefined
  );
}
