import type { MunicipalFacility, RoadsideSegment } from '@parkio/types';
import { IZELMAN_ROADSIDE_SOURCE_LABEL } from '@parkio/types';
import { useSyncExternalStore } from 'react';

/**
 * What this tab last heard about roadside publication from a successful facilities answer
 * (`X-Parkio-Roadside-Published`): `true` or `false`, `'absent'` from a server that does not send
 * the header, `'unknown'` before any answer. A failed call changes nothing. `true` and `false` are
 * kept in the tab's session storage, so a reload asks for roadside rows at once, or never.
 */
export type RoadsidePublication = boolean | 'absent' | 'unknown';

const ROADSIDE_PUBLISHED_KEY = 'parkio.roadsidePublished';
let publication: RoadsidePublication | null = null;
const publicationListeners = new Set<() => void>();

function storedPublication(): RoadsidePublication {
  try {
    const stored = sessionStorage.getItem(ROADSIDE_PUBLISHED_KEY);
    return stored === 'true' ? true : stored === 'false' ? false : 'unknown';
  } catch {
    return 'unknown'; // Storage blocked: wait for this page's first answer.
  }
}

export function roadsidePublication(): RoadsidePublication {
  publication ??= storedPublication();
  return publication;
}

/** Records the flag of a successful facilities answer; `null` is an answer without the header. */
export function rememberRoadsidePublished(published: boolean | null): void {
  const next: RoadsidePublication = published ?? 'absent';
  const changed = next !== roadsidePublication();
  try {
    if (typeof next === 'boolean') sessionStorage.setItem(ROADSIDE_PUBLISHED_KEY, String(next));
    else sessionStorage.removeItem(ROADSIDE_PUBLISHED_KEY);
  } catch {
    // Storage blocked or full: this page still remembers it.
  }
  if (!changed) return;
  publication = next;
  publicationListeners.forEach((listener) => listener());
}

function subscribeRoadsidePublication(listener: () => void): () => void {
  publicationListeners.add(listener);
  return () => publicationListeners.delete(listener);
}

export function useRoadsidePublication(): RoadsidePublication {
  return useSyncExternalStore(subscribeRoadsidePublication, roadsidePublication, roadsidePublication);
}

/**
 * Roadside rows are asked for once a facilities answer said they are published, or came from an
 * older server that does not say (as before the header). Before any answer the request waits, so
 * a tab whose server does not publish them sends none.
 */
export function roadsideRequestAllowed(value: RoadsidePublication): boolean {
  return value === true || value === 'absent';
}

export function resetRoadsidePublicationForTests(): void {
  publication = null;
  try {
    sessionStorage.removeItem(ROADSIDE_PUBLISHED_KEY);
  } catch {
    // Nothing stored.
  }
}

/** The roadside nearby API answers within 5 km at most, whatever the facility radius. */
export const ROADSIDE_MAX_RADIUS_METERS = 5_000;

/** True when a municipal-shaped row is an İZELMAN roadside projection. */
export function isIzelmanRoadsideFacility(
  facility: Pick<MunicipalFacility, 'sourceLabel'>,
): boolean {
  return facility.sourceLabel === IZELMAN_ROADSIDE_SOURCE_LABEL;
}

/** An older server answers 404 for a street. It is the one that sends no `sourceListDate`, not even null. */
export function hasFacilityPage(facility: Pick<MunicipalFacility, 'sourceLabel' | 'sourceListDate'>): boolean {
  return !isIzelmanRoadsideFacility(facility) || facility.sourceListDate !== undefined;
}

/**
 * Projects authenticated roadside nearby rows onto the municipal facility shape
 * for map markers / list reuse. Occupancy stays unavailable; access UNKNOWN.
 */
export function toMunicipalFacilityFromRoadside(segment: RoadsideSegment): MunicipalFacility {
  const address =
    segment.address?.trim()
    || [segment.neighborhood, segment.district].filter(Boolean).join(', ')
    || null;
  return {
    id: segment.id,
    displayName: segment.displayName,
    operatorName: 'İZELMAN A.Ş.',
    facilityType: 'ON_STREET',
    addressText: address,
    latitude: segment.latitude,
    longitude: segment.longitude,
    capacityTotal: segment.capacityTotal,
    availableSpaces: null,
    occupiedSpaces: null,
    freshness: 'UNAVAILABLE',
    attribution:
      segment.attribution?.trim()
      || 'İzmir Metropolitan Municipality / İZELMAN A.Ş.',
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
