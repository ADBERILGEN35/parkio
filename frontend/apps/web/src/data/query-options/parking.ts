import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query';
import type {
  MunicipalFacilityNearbyParams,
  NearbySearchParams,
  ParkingSessionHistoryResponse,
  RoadsideSegmentNearbyParams,
} from '@parkio/types';
import type { ParkioSdk } from '@/app/sdk';
import { parkingKeys, type NearbyParkingFilters } from '../keys';

/** Default page size for ParkingSession history (backend allows 1–100). */
export const PARKING_SESSION_HISTORY_PAGE_SIZE = 20;

/**
 * Nearby discovery polls while the page is visible, as mobile does (#669): community
 * spots die in minutes and municipal occupancy goes stale in 15. TanStack Query pauses
 * the interval in a hidden tab, and refetchOnWindowFocus catches up on return.
 */
export const DISCOVERY_REFETCH_INTERVAL_MS = 30_000;

/** Polled while visible: a spot in review is decided, published and expires within minutes. */
export function mySpotsQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: parkingKeys.mySpots(),
    queryFn: ({ signal }) => sdk.parkingApi.getMySpots({ signal }),
    refetchInterval: DISCOVERY_REFETCH_INTERVAL_MS,
  });
}

export function nearbySpotsQueryOptions(sdk: ParkioSdk, filters: NearbyParkingFilters) {
  return queryOptions({
    queryKey: parkingKeys.nearby(filters),
    queryFn: ({ signal }) =>
      sdk.parkingApi.getNearbySpots(filters as NearbySearchParams, signal),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    refetchInterval: DISCOVERY_REFETCH_INTERVAL_MS,
  });
}

/** Municipal facility nearby — separate query key from community spots. */
export function nearbyMunicipalFacilitiesQueryOptions(
  sdk: ParkioSdk,
  filters: MunicipalFacilityNearbyParams,
) {
  return queryOptions({
    queryKey: parkingKeys.municipalNearby(filters),
    queryFn: ({ signal }) => sdk.parkingApi.getNearbyMunicipalFacilities(filters, signal),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    refetchInterval: DISCOVERY_REFETCH_INTERVAL_MS,
  });
}

/** İZELMAN roadside nearby — separate inventory; cap radius at API max 5000 m. */
export function nearbyRoadsideSegmentsQueryOptions(
  sdk: ParkioSdk,
  filters: RoadsideSegmentNearbyParams,
) {
  return queryOptions({
    queryKey: parkingKeys.roadsideNearby(filters),
    queryFn: ({ signal }) => sdk.parkingApi.getNearbyRoadsideSegments(filters, signal),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

export function municipalFacilityDetailQueryOptions(sdk: ParkioSdk, facilityId: string) {
  return queryOptions({
    queryKey: parkingKeys.municipalFacility(facilityId),
    queryFn: ({ signal }) => sdk.parkingApi.getMunicipalFacility(facilityId, { signal }),
  });
}

/** Polled like the map list, so an open detail page sees expiry and other drivers' actions. */
export function spotDetailQueryOptions(sdk: ParkioSdk, spotId: string) {
  return queryOptions({
    queryKey: parkingKeys.spot(spotId),
    queryFn: ({ signal }) => sdk.parkingApi.getSpot(spotId, { signal }),
    refetchInterval: DISCOVERY_REFETCH_INTERVAL_MS,
  });
}

/**
 * Active ParkingSession for the authenticated user.
 * SDK maps HTTP 204 to `null` (normal empty state — not an error).
 * Callers must gate with authentication (`enabled: isAuthenticated`) — this
 * factory alone does not refuse anonymous requests.
 */
export function activeParkingSessionQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: parkingKeys.activeSession(),
    queryFn: ({ signal }) => sdk.parkingApi.getActiveParkingSession(signal),
  });
}

/**
 * Effective confirm / reminder / auto-complete windows from parking-service.
 * Long staleTime — config is env-driven and changes only on redeploy.
 */
export function parkingSessionLifecycleConfigQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: parkingKeys.sessionLifecycleConfig(),
    queryFn: ({ signal }) => sdk.parkingApi.getParkingSessionLifecycleConfig(signal),
    staleTime: 5 * 60_000,
  });
}

/**
 * Cursor-paginated terminal ParkingSession history.
 * Backend order: startedAt DESC, id DESC. ACTIVE rows are not part of the
 * contract; callers still filter defensively before exposing delete actions.
 * Callers must gate with authentication — this factory alone does not refuse
 * anonymous requests.
 */
export function parkingSessionHistoryInfiniteQueryOptions(
  sdk: ParkioSdk,
  size: number = PARKING_SESSION_HISTORY_PAGE_SIZE,
) {
  return infiniteQueryOptions({
    queryKey: parkingKeys.sessionHistory(size),
    queryFn: ({ pageParam, signal }): Promise<ParkingSessionHistoryResponse> =>
      sdk.parkingApi.getParkingSessionHistory(
        pageParam ? { size, cursor: pageParam } : { size },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

/**
 * A signed photo link lives for hours; a new one changes the image URL and downloads the photo
 * again, so a tab switch must not fetch one. The page asks again when the image fails to load.
 */
export const SPOT_MEDIA_URL_STALE_MS = 10 * 60_000;

export function spotMediaAccessUrlQueryOptions(sdk: ParkioSdk, spotId: string) {
  return queryOptions({
    queryKey: parkingKeys.spotMediaAccessUrl(spotId),
    queryFn: ({ signal }) => sdk.parkingApi.getSpotMediaAccessUrl(spotId, { signal }),
    staleTime: SPOT_MEDIA_URL_STALE_MS,
    gcTime: SPOT_MEDIA_URL_STALE_MS,
    refetchOnWindowFocus: false,
  });
}
