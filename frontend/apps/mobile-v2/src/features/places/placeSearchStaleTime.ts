import type { PlaceSearchAnswer } from './placeSearchAnswer';

/**
 * The server answers an empty list also when its geocoding provider is down, and only its car parks
 * while the provider is busy, so only a whole answer with places is reused; the same words typed
 * again ask again.
 */
export function placeSearchStaleTime(query: { state: { data?: PlaceSearchAnswer } }): number {
  const data = query.state.data;
  return data && data.places.length > 0 && !data.onlyCarParks ? 5 * 60_000 : 0;
}
