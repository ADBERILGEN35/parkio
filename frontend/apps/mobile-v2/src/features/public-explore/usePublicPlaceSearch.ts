import { useQuery } from '@tanstack/react-query';
import type { LatLng } from '@parkio/geo';
import { publicPlaceSearchQueryOptions } from '@/data/query-options/publicGeocoding';
import { useDebouncedPlaceQuery } from '@/features/places/useDebouncedPlaceQuery';
import { placeSearchStaleTime } from '@/features/places/placeSearchStaleTime';

/** Match certified web/public Explore debounce. Authenticated search stays at 300ms. */
export const PUBLIC_PLACE_SEARCH_DEBOUNCE_MS = 400;

/**
 * Debounced public destination typeahead (≥3 chars).
 * Uses AbortSignal via React Query (latest query wins). Never retries 429.
 */
export function usePublicPlaceSearch(query: string, near?: LatLng | null) {
  const search = useDebouncedPlaceQuery(query, near, PUBLIC_PLACE_SEARCH_DEBOUNCE_MS);
  return useQuery({
    ...publicPlaceSearchQueryOptions(search.text, search.near),
    retry: false,
    staleTime: placeSearchStaleTime,
  });
}
