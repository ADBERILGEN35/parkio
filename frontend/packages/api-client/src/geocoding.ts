import type { AxiosInstance } from 'axios';
import type { GeocodeResult, GeocodeSearchResponse } from '@parkio/types';
import { geocodingSearchParams, type GeocodeNearPoint } from './geocoding-params';

/**
 * Forward-geocoding client. Calls the authenticated gateway route
 * `GET /api/v1/geocoding/search` (proxied to parking-service, ADR-014) instead of
 * a third-party provider directly — so it inherits auth, the correlation id, the
 * 401-refresh flow and the standard error envelope from the shared api client.
 */
export function createGeocodingApi(client: AxiosInstance) {
  return {
    /**
     * Resolve free text into candidate places. The backend validates the query
     * (3–256 chars) and limit (1–10); a provider outage degrades to an empty list.
     * `near` (optional, #811) makes the provider prefer places around that point;
     * omitted or invalid, the search has no area preference.
     */
    searchPlaces(
      query: string,
      limit?: number,
      signal?: AbortSignal,
      near?: GeocodeNearPoint | null,
    ): Promise<GeocodeResult[]> {
      return client
        .get<GeocodeSearchResponse>('/geocoding/search', {
          params: geocodingSearchParams(query, limit, near),
          signal,
        })
        .then((r) => r.data.results);
    },

    /**
     * The same search with its whole answer, for callers that tell "nothing matches" from
     * "the provider did not answer" (`degraded`).
     */
    searchPlacesResponse(
      query: string,
      limit?: number,
      signal?: AbortSignal,
      near?: GeocodeNearPoint | null,
    ): Promise<GeocodeSearchResponse> {
      return client
        .get<GeocodeSearchResponse>('/geocoding/search', {
          params: geocodingSearchParams(query, limit, near),
          signal,
        })
        .then((r) => r.data);
    },
  };
}

export type GeocodingApi = ReturnType<typeof createGeocodingApi>;
