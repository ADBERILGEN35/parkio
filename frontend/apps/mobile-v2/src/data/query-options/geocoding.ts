import { queryOptions } from '@tanstack/react-query';
import type { LatLng } from '@parkio/geo';
import { isSearchablePlaceQuery } from '@/features/places/placeQueryLimits';
import { placeSearchArea } from '@/features/places/placeSearchArea';
import { placeSearchAnswer } from '@/features/places/placeSearchAnswer';
import { placeSearchStaleTime } from '@/features/places/placeSearchStaleTime';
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
        .then((answer) => placeSearchAnswer(answer, area)),
    enabled: isSearchablePlaceQuery(trimmed),
    staleTime: placeSearchStaleTime,
  });
}
