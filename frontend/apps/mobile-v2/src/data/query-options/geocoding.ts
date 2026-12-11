import { queryOptions } from '@tanstack/react-query';
import { placesFromSearchResponse } from '@/features/places/placeSearchAnswer';
import { geocodingApi } from '@/services/api';
import { geocodingKeys } from '../keys';

export function placeSearchQueryOptions(query: string) {
  const trimmed = query.trim();
  return queryOptions({
    queryKey: geocodingKeys.places(trimmed),
    queryFn: ({ signal }) =>
      geocodingApi.searchPlacesResponse(trimmed, 8, signal).then(placesFromSearchResponse),
    enabled: trimmed.length >= 3,
    staleTime: 5 * 60_000,
  });
}
