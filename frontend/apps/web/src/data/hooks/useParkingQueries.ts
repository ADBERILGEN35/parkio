import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  MunicipalFacility,
  MunicipalFacilityNearbyParams,
  NearbySearchParams,
  RoadsideSegmentNearbyParams,
  Spot,
} from '@parkio/types';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { parkingKeys } from '@/data/keys';
import { DEFAULT_MUNICIPAL_RADIUS_METERS } from '@/lib/municipalDiscoveryRadius';
import {
  DISCOVERY_REFETCH_INTERVAL_MS,
  isNotFound,
  municipalFacilityDetailQueryOptions,
  mySpotsQueryOptions,
  nearbyMunicipalFacilitiesQueryOptions,
  nearbyRoadsideSegmentsQueryOptions,
  nearbySpotsQueryOptions,
  ownSpotQueryOptions,
  spotDetailQueryOptions,
  spotMediaAccessUrlQueryOptions,
} from '../query-options/parking';

export function useMySpotsQuery() {
  const sdk = useParkioSdk();
  return useQuery(mySpotsQueryOptions(sdk));
}

/** A spot already in the cached my-spots list is known to be the viewer's: no wait for the read. */
export function useOwnSpotQuery(spotId: string) {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useQuery({
    ...ownSpotQueryOptions(sdk, spotId),
    initialData: () =>
      queryClient.getQueryData<Spot[]>(parkingKeys.mySpots())?.some((own) => own.id === spotId) ||
      undefined,
  });
}

export function useNearbySpotsQuery(params: NearbySearchParams | null) {
  const sdk = useParkioSdk();
  return useQuery({
    ...nearbySpotsQueryOptions(
      sdk,
      params ?? { lat: 0, lng: 0 },
    ),
    enabled: params !== null,
  });
}

/**
 * Municipal facilities nearby — enable only when WEB-MUNI discovery flag is on. Each successful
 * answer also says whether roadside rows are published; the map asks for them only then.
 */
export function useNearbyMunicipalFacilitiesQuery(
  params: MunicipalFacilityNearbyParams | null,
  options?: { enabled?: boolean },
) {
  const sdk = useParkioSdk();
  return useQuery({
    ...nearbyMunicipalFacilitiesQueryOptions(
      sdk,
      params ?? { lat: 0, lng: 0, radiusMeters: DEFAULT_MUNICIPAL_RADIUS_METERS },
    ),
    enabled: (options?.enabled ?? true) && params !== null,
  });
}

/** İZELMAN roadside nearby — authenticated map inventory (max r=5 km). */
export function useNearbyRoadsideSegmentsQuery(
  params: RoadsideSegmentNearbyParams | null,
  options?: { enabled?: boolean },
) {
  const sdk = useParkioSdk();
  return useQuery({
    ...nearbyRoadsideSegmentsQueryOptions(
      sdk,
      params ?? { lat: 0, lng: 0, radiusMeters: DEFAULT_MUNICIPAL_RADIUS_METERS, limit: 50 },
    ),
    enabled: (options?.enabled ?? true) && params !== null,
  });
}

/** A car park as the newest of the map's lists holds it, which is the record its own page gets, and when that list was read. */
function listedFacility(queryClient: QueryClient, facilityId: string | null) {
  const lists = queryClient.getQueryCache().findAll({ queryKey: parkingKeys.municipalNearbyRoot() });
  lists.sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  for (const { state } of lists) {
    const facility = (state.data as MunicipalFacility[] | undefined)?.find(({ id }) => id === facilityId);
    if (facility) return { facility, readAt: state.dataUpdatedAt };
  }
  return undefined;
}

/**
 * The car park of an open page, asked for like the map lists: its live number is out of date after
 * minutes. Not in the shared options, which the saved places use for every favourite car park.
 * One that the map has listed is there at once, as old as that list, and is asked for all the same.
 */
export function useMunicipalFacilityDetailQuery(
  facilityId: string | null,
  options?: { enabled?: boolean },
) {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useQuery({
    ...municipalFacilityDetailQueryOptions(sdk, facilityId ?? ''),
    enabled: (options?.enabled ?? true) && Boolean(facilityId),
    initialData: () => listedFacility(queryClient, facilityId)?.facility,
    initialDataUpdatedAt: () => listedFacility(queryClient, facilityId)?.readAt,
    refetchOnMount: (query) => (query.state.dataUpdateCount === 0 ? 'always' : true),
    // A car park that is gone stays gone. One that never loaded waits for a press: each new read would
    // take its error and the retry off the screen.
    refetchInterval: (query) =>
      query.state.data === undefined || isNotFound(query.state.error) ? false : DISCOVERY_REFETCH_INTERVAL_MS,
  });
}

export function useSpotDetailQuery(spotId: string) {
  const sdk = useParkioSdk();
  return useQuery({
    ...spotDetailQueryOptions(sdk, spotId),
    enabled: Boolean(spotId),
  });
}

export function useSpotMediaAccessUrlQuery(spotId: string, options?: { enabled?: boolean }) {
  const sdk = useParkioSdk();
  return useQuery({
    ...spotMediaAccessUrlQueryOptions(sdk, spotId),
    enabled: (options?.enabled ?? true) && Boolean(spotId),
  });
}
