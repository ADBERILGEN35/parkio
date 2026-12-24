import { queryOptions } from '@tanstack/react-query';
import type { LatLng } from '@parkio/geo';
import { isSearchablePlaceQuery } from '@/features/places/placeQueryLimits';
import { placesNearFirst, placeSearchArea } from '@/features/places/placeSearchArea';
import { placesFromSearchResponse } from '@/features/places/placeSearchAnswer';
import { geocodingApi } from '@/services/api';
import { geocodingKeys } from '../keys';

export function placeSearchQueryOptions(query: string, near?: LatLng | null) {
  const trimmed = query.trim();
  const area = placeSearchArea(near);
  return queryOptions({
    queryKey: geocodingKeys.places(trimmed, area),
    queryFn: ({ signal }) =>
      geocodingApi
        .searchPlacesResponse(trimmed, 8, signal, area)
        .then((answer) => placesNearFirst(placesFromSearchResponse(answer), area)),
    enabled: isSearchablePlaceQuery(trimmed),
    staleTime: 5 * 60_000,
  });
}
