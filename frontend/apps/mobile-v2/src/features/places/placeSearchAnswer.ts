import type { GeocodeResult, GeocodeSearchResponse } from '@parkio/types';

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

/**
 * The places of a search answer. An answer marked `degraded` has none and is raised as
 * {@link PlaceSearchBusyError}, so no screen reads it as an empty result and nothing caches it.
 * Backends that predate the flag never send it.
 */
export function placesFromSearchResponse(response: GeocodeSearchResponse): GeocodeResult[] {
  if (response.degraded === true && response.results.length === 0) throw new PlaceSearchBusyError();
  return response.results;
}
