import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query';
import { isUsableSpot, isValidLatLng } from '@parkio/geo';
import { isParkioApiError, MY_SPOTS_MAX_LIMIT } from '@parkio/api-client';
import type {
  MediaVariant,
  MunicipalFacility,
  MunicipalFacilityNearbyResult,
  NearbySearchParams,
  ParkingSessionHistoryResponse,
  Spot,
} from '@parkio/types';
import { appConfig } from '@/config/env';
import { parkingApi } from '@/services/api';
import {
  parkingKeys,
  type NearbyMunicipalFilters,
  type NearbyParkingFilters,
} from '../keys';

/** Default page size for ParkingSession history (backend allows 1–100). */
export const PARKING_SESSION_HISTORY_PAGE_SIZE = 20;

/** The newest spots only: the list is not paged yet, and the server caps an answer at this size. */
export const MY_SPOTS_LIMIT = MY_SPOTS_MAX_LIMIT;

export function mySpotsQueryOptions() {
  return queryOptions({
    queryKey: parkingKeys.mySpots(),
    queryFn: ({ signal }) => parkingApi.getMySpots({ signal, limit: MY_SPOTS_LIMIT }),
  });
}

/**
 * Active ParkingSession for the authenticated user.
 * SDK maps HTTP 204 to `null` (normal empty — not an error).
 */
/**
 * The caller's own record of one spot, whatever its age: null when the spot is not theirs (the
 * server answers 404 for another user's spot, as for a missing one).
 */
export function ownSpotQueryOptions(spotId: string) {
  return queryOptions({
    queryKey: parkingKeys.ownSpot(spotId),
    queryFn: ({ signal }): Promise<Spot | null> =>
      parkingApi.getMySpot(spotId, { signal }).catch((error: unknown) => {
        if (isParkioApiError(error) && error.status === 404) return null;
        throw error;
      }),
  });
}

export function activeParkingSessionQueryOptions() {
  return queryOptions({
    queryKey: parkingKeys.activeSession(),
    queryFn: ({ signal }) => parkingApi.getActiveParkingSession(signal),
  });
}

/** Effective confirm/reminder/auto-complete windows from parking-service. */
export function parkingSessionLifecycleConfigQueryOptions() {
  return queryOptions({
    queryKey: parkingKeys.sessionLifecycleConfig(),
    queryFn: ({ signal }) => parkingApi.getParkingSessionLifecycleConfig(signal),
    staleTime: 5 * 60_000,
  });
}

/**
 * Cursor-paginated terminal ParkingSession history (S1-P0-11).
 * Backend order: startedAt DESC, id DESC. ACTIVE rows are not part of the contract;
 * callers still filter defensively before exposing delete actions.
 */
export function parkingSessionHistoryInfiniteQueryOptions(
  size: number = PARKING_SESSION_HISTORY_PAGE_SIZE,
) {
  return infiniteQueryOptions({
    queryKey: parkingKeys.sessionHistory(size),
    queryFn: ({ pageParam, signal }): Promise<ParkingSessionHistoryResponse> =>
      parkingApi.getParkingSessionHistory(
        pageParam ? { size, cursor: pageParam } : { size },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

export function nearbySpotsQueryOptions(filters: NearbyParkingFilters) {
  return queryOptions({
    queryKey: parkingKeys.nearby(filters),
    queryFn: async ({ signal }) => {
      const spots = await parkingApi.getNearbySpots(filters as NearbySearchParams, signal);
      return spots.filter(isUsableSpot);
    },
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
}

export function spotDetailQueryOptions(spotId: string) {
  return queryOptions({
    queryKey: parkingKeys.spot(spotId),
    queryFn: ({ signal }) => parkingApi.getSpot(spotId, { signal }),
    enabled: spotId.length > 0,
  });
}

/**
 * `small` for rows, cards and thumbnails. Only the small copy is named in the request: a server
 * without small copies ignores the parameter and answers the original, which still shows.
 */
export function spotMediaAccessUrlQueryOptions(spotId: string, variant: MediaVariant = 'original') {
  return queryOptions({
    queryKey: parkingKeys.spotMediaAccessUrl(spotId, variant),
    queryFn: ({ signal }) =>
      parkingApi.getSpotMediaAccessUrl(spotId, variant === 'small' ? { signal, variant } : { signal }),
    staleTime: 3 * 60_000,
    gcTime: 4 * 60_000,
  });
}

function isUsableMunicipalRadius(radiusMeters: number): boolean {
  return typeof radiusMeters === 'number' && Number.isFinite(radiusMeters) && radiusMeters > 0;
}

/**
 * Nearby municipal facilities (MOBILE-MUNI-V2-01), and whether the server also publishes the street
 * car parks ({@link nearbyRoadsideSegmentsQueryOptions}).
 * Separate inventory from {@link nearbySpotsQueryOptions} — never fuse results.
 * Disabled when the feature flag is off or coordinates/radius are invalid → no request.
 */
export function nearbyMunicipalFacilitiesQueryOptions(filters: NearbyMunicipalFilters) {
  const enabled =
    appConfig.features.municipalDiscovery &&
    isValidLatLng(filters.lat, filters.lng) &&
    isUsableMunicipalRadius(filters.radiusMeters);

  return queryOptions({
    queryKey: parkingKeys.municipalNearby(filters),
    queryFn: ({ signal }): Promise<MunicipalFacilityNearbyResult> =>
      parkingApi.getNearbyMunicipalFacilitiesWithRoadsideFlag(
        {
          lat: filters.lat,
          lng: filters.lng,
          radiusMeters: filters.radiusMeters,
          ...(filters.limit !== undefined ? { limit: filters.limit } : {}),
        },
        signal,
      ),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
}

/** The most street car parks that the server answers with. */
const ROADSIDE_RESULT_LIMIT = 50;

/**
 * İzmir's street car parks near a point. Only a server that publishes them has an answer, so ask after
 * a car park answer said so. They are a copy of the city's list, not a reading: no need to ask often.
 */
export function nearbyRoadsideSegmentsQueryOptions(
  near: Pick<NearbyMunicipalFilters, 'lat' | 'lng' | 'radiusMeters'>,
) {
  const filters = { ...near, limit: ROADSIDE_RESULT_LIMIT };
  return queryOptions({
    queryKey: parkingKeys.roadsideNearby(filters),
    queryFn: ({ signal }) => parkingApi.getNearbyRoadsideSegments(filters, signal),
    placeholderData: keepPreviousData,
    staleTime: 10 * 60_000,
  });
}

/**
 * Municipal facility detail — same {@link MunicipalFacility} DTO as nearby items.
 * No field stripping: occupiedSpaces / capacity / freshness remain for later UI.
 */
export function municipalFacilityDetailQueryOptions(facilityId: string) {
  const id = facilityId.trim();
  return queryOptions({
    queryKey: parkingKeys.municipalFacility(id),
    queryFn: ({ signal }): Promise<MunicipalFacility> =>
      parkingApi.getMunicipalFacility(id, { signal }),
    enabled: appConfig.features.municipalDiscovery && id.length > 0,
    staleTime: 10_000,
  });
}
