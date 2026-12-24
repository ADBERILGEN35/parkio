import { queryOptions } from '@tanstack/react-query';
import type { LatLng } from '@parkio/geo';
import { publicGeocodingKeys } from '@/data/keys';
import { publicGeocodingApi } from '@/services/api';
import { isSearchablePlaceQuery } from '@/features/places/placeQueryLimits';
import { placesNearFirst, placeSearchArea } from '@/features/places/placeSearchArea';
import { placesFromSearchResponse } from '@/features/places/placeSearchAnswer';

/** Certified public autocomplete limit (R6G / web Public Explore). */
export const PUBLIC_GEOCODING_RESULT_LIMIT = 5;

/**
 * Anonymous destination search — GET /public/geocoding/search.
 * Never shares keys or queryFns with private {@link placeSearchQueryOptions}.
 */
export function publicPlaceSearchQueryOptions(query: string, near?: LatLng | null) {
  const trimmed = query.trim();
  const area = placeSearchArea(near);
  return queryOptions({
    queryKey: publicGeocodingKeys.places(trimmed, area),
    queryFn: ({ signal }) =>
      publicGeocodingApi
        .searchPlacesResponse(trimmed, PUBLIC_GEOCODING_RESULT_LIMIT, signal, area)
        .then((answer) => placesNearFirst(placesFromSearchResponse(answer), area)),
    enabled: isSearchablePlaceQuery(trimmed),
    staleTime: 5 * 60_000,
    retry: false,
  });
}
