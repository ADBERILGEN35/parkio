import type { UseQueryResult } from '@tanstack/react-query';
import type { LatLng } from '@parkio/geo';
import type { GeocodeResult, GeocodeSearchResponse } from '@parkio/types';
import { placesNearFirst } from './placeSearchArea';

/**
 * The place provider was not asked or did not answer (rate limit, open breaker, timeout): the
 * search did not run, which is not "no such place" (E2E-M1-10).
 */
export class PlaceSearchBusyError extends Error {
  constructor() {
    super('Place search is busy');
    this.name = 'PlaceSearchBusyError';
  }
}

export interface PlaceSearchAnswer {
  places: GeocodeResult[];
  /** The place provider did not take part: these are the car parks the server knows by that name. */
  onlyCarParks: boolean;
}

/**
 * The places of a search answer, those near the area first. An answer marked `degraded` without any
 * is raised as {@link PlaceSearchBusyError}, so no screen reads it as an empty result and nothing
 * caches it. Backends that predate the flag never send it.
 */
export function placeSearchAnswer(
  { results, degraded }: GeocodeSearchResponse,
  area: LatLng | null,
): PlaceSearchAnswer {
  const onlyCarParks = degraded === true;
  if (onlyCarParks && results.length === 0) throw new PlaceSearchBusyError();
  return { places: placesNearFirst(results, area), onlyCarParks };
}

/** What the search boxes read of a search. */
export function placeSearchView({
  data,
  error,
  fetchStatus,
  isError,
  isFetching,
  refetch,
}: UseQueryResult<PlaceSearchAnswer>) {
  return {
    data: data?.places,
    onlyCarParks: data?.onlyCarParks === true,
    error,
    fetchStatus,
    isError,
    isFetching,
    refetch,
  };
}
