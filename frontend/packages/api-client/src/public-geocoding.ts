import type { GeocodeResult, GeocodeSearchResponse } from '@parkio/types';
import type { AxiosInstance } from 'axios';
import { geocodingSearchParams, type GeocodeNearPoint } from './geocoding-params';

/**
 * Anonymous destination geocoding for Public Explore (R6G-A/B).
 * Calls {@code GET /api/v1/public/geocoding/search} — no auth, no saved/favourites/recents.
 * Shape matches {@link GeocodingApi.searchPlaces} so shared autocomplete helpers can reuse it.
 */
export function createPublicGeocodingApi(client: AxiosInstance) {
  return {
    /**
     * Resolve free text into candidate places. Prefer {@code limit = 5}.
     * Server validates q (3–256) and limit (1–10); provider outage → empty list (200).
     * `near` (optional, #811) makes the provider prefer places around that point.
     */
    searchPlaces(
      query: string,
      limit?: number,
      signal?: AbortSignal,
      near?: GeocodeNearPoint | null,
    ): Promise<GeocodeResult[]> {
      return client
        .get<GeocodeSearchResponse>('/public/geocoding/search', {
          params: geocodingSearchParams(query, limit, near),
          signal,
        })
        .then((r) => r.data.results);
    },

    /** The same search with its whole answer, `degraded` included (see {@link GeocodingApi}). */
    searchPlacesResponse(
      query: string,
      limit?: number,
      signal?: AbortSignal,
      near?: GeocodeNearPoint | null,
    ): Promise<GeocodeSearchResponse> {
      return client
        .get<GeocodeSearchResponse>('/public/geocoding/search', {
          params: geocodingSearchParams(query, limit, near),
          signal,
        })
        .then((r) => r.data);
    },
  };
}

export type PublicGeocodingApi = ReturnType<typeof createPublicGeocodingApi>;
