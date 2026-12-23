import { queryOptions } from '@tanstack/react-query';
import type { LatLng } from '@parkio/geo';
import { placeSearchArea } from '@/features/places/placeSearchArea';
import { placesFromSearchResponse } from '@/features/places/placeSearchAnswer';
import { geocodingApi } from '@/services/api';
import { geocodingKeys } from '../keys';

export function placeSearchQueryOptions(query: string, near?: LatLng | null) {
  const trimmed = query.trim();
  const area = placeSearchArea(near);
  return queryOptions({
    queryKey: geocodingKeys.places(trimmed, area),
    queryFn: ({ signal }) =>
      geocodingApi.searchPlacesResponse(trimmed, 8, signal, area).then(placesFromSearchResponse),
    enabled: trimmed.length >= 3,
    staleTime: 5 * 60_000,
  });
}
