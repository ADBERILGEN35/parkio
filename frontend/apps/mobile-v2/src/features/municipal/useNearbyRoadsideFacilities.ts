import { useQuery } from '@tanstack/react-query';
import type { LatLng } from '@parkio/geo';
import type {
  MunicipalFacility,
  MunicipalFacilityNearbyResult,
  RoadsideSegment,
} from '@parkio/types';
import {
  nearbyMunicipalFacilitiesQueryOptions,
  nearbyRoadsideSegmentsQueryOptions,
} from '@/data/query-options/parking';
import { useSteadyLoad } from '@/features/map/useSteadyLoad';
import { toMunicipalFacilityFromRoadside } from './roadsideInventory';

const NO_STREETS: MunicipalFacility[] = [];
const publishesStreets = (answer: MunicipalFacilityNearbyResult) => answer.roadsidePublished === true;
const toFacilities = (segments: RoadsideSegment[]) => segments.map(toMunicipalFacilityFromRoadside);

/**
 * İzmir's street car parks for the same search as `useNearbyMunicipalFacilities`. Its answer says
 * whether the server publishes them; before that, and where the server says no or nothing, none are
 * asked for.
 */
export function useNearbyRoadsideFacilities(
  center: LatLng | null,
  radiusMeters: number,
  carParkLimit: number,
  { active = true }: { active?: boolean } = {},
) {
  const near = { lat: center?.lat ?? 0, lng: center?.lng ?? 0, radiusMeters };
  // Reads the answer that the car park search keeps; it sends nothing itself.
  const { data: published = false } = useQuery({
    ...nearbyMunicipalFacilitiesQueryOptions({ ...near, limit: carParkLimit }),
    select: publishesStreets,
    enabled: false,
  });
  const streets = useQuery({
    ...nearbyRoadsideSegmentsQueryOptions(near),
    select: toFacilities,
    enabled: published && center !== null && active,
    refetchInterval: ({ state }) => (state.status === 'error' ? 30_000 : false),
  });
  const load = useSteadyLoad(
    {
      // Those of the search before this one are no answer to it.
      data: streets.isPlaceholderData ? undefined : streets.data,
      isError: streets.isError,
      error: streets.error,
      fetchStatus: streets.fetchStatus,
      refetch: streets.refetch,
    },
    `${near.lat}/${near.lng}/${radiusMeters}`,
  );
  return {
    facilities: published ? (streets.data ?? NO_STREETS) : NO_STREETS,
    /** They have answered for this search, or could not, or are not asked for. */
    settled: !published || streets.isFetched,
    /** Where this search for them stands; `ready` also where none are asked for. */
    state: published ? load.state : 'ready',
    retry: load.retry,
  };
}
