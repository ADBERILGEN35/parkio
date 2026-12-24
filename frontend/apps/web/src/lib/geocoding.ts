/**
 * Forward geocoding (address/place text → coordinates) for the `/map` search.
 *
 * Routed through the authenticated backend (`GET /api/v1/geocoding/search` via the
 * gateway → parking-service → provider), NOT called from the browser (ADR-014).
 * The provider, its key/host and usage-policy handling live server-side; this
 * module is a thin pass-through that preserves the existing `GeocodeResult`
 * contract so callers (`usePlaceAutocomplete`, MapPage, UploadPage) are unchanged.
 */
import type { GeocodingApi } from '@parkio/api-client';
import type { LatLng } from '@parkio/geo';
import type { GeocodeSearchResponse } from '@parkio/types';

export type { GeocodeResult } from '@parkio/types';

/** Max suggestions the place search lists. */
export const GEOCODING_RESULT_LIMIT = 5;

/**
 * Candidates requested from the geocoder: the backend's maximum. More than the search lists, so that
 * places near the visible map and the ones left after dropping repeats can fill the list (#811). The
 * request also carries the map centre, so the provider picks these candidates around it first.
 */
export const GEOCODING_FETCH_LIMIT = 10;

/** The longest query the backend accepts. */
export const GEOCODING_QUERY_MAX_LENGTH = 256;

/**
 * The place provider was not asked or did not answer (rate limit, open breaker, timeout): the
 * search did not run, which is not "no such place".
 */
export class PlaceSearchBusyError extends Error {
  constructor() {
    super('Place search is busy');
    this.name = 'PlaceSearchBusyError';
  }
}

/**
 * A search answer as it came, unless it is marked `degraded` and holds nothing: that is raised as
 * {@link PlaceSearchBusyError}, so no caller reads it as an empty result. One that is marked and holds car
 * parks keeps its mark: no places were searched. Backends that predate the flag never send it.
 */
export function answeredSearch(response: GeocodeSearchResponse): GeocodeSearchResponse {
  if (response.degraded === true && response.results.length === 0) throw new PlaceSearchBusyError();
  return response;
}

/**
 * Geocode free-text into up to {@link GEOCODING_FETCH_LIMIT} candidate places.
 * Country/language bias now lives server-side. Throws on network or non-2xx
 * responses (the shared api client maps these to a {@code ParkioApiError}) so
 * callers can show a friendly error without breaking the separate parking search.
 *
 * `near` (the visible map's centre) makes the server prefer places around it (#811).
 */
export async function geocodePlaces(
  geocodingApi: GeocodingApi,
  query: string,
  signal?: AbortSignal,
  near?: LatLng | null,
): Promise<GeocodeSearchResponse> {
  const trimmed = query.trim();
  if (!trimmed) return { results: [] };
  return geocodingApi.searchPlacesResponse(trimmed, GEOCODING_FETCH_LIMIT, signal, near);
}
