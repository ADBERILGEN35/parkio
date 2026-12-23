import { haversineMeters, isValidLatLng, type LatLng } from '@parkio/geo';
import type { GeocodeResult } from '@parkio/types';

/** Places within this distance of the area count as near it, as on the web. */
const NEAR_AREA_M = 50_000;

/**
 * The area a place search prefers (#811), to one decimal like the request itself (about 10 km):
 * a small move of the map is then the same search, and nothing finer enters the cache key.
 */
export function placeSearchArea(near: LatLng | null | undefined): LatLng | null {
  if (!near || !isValidLatLng(near.lat, near.lng)) return null;
  const tenth = (value: number) => Math.round(value * 10) / 10 + 0;
  return { lat: tenth(near.lat), lng: tenth(near.lng) };
}

/** Near places first; each group keeps the provider's order, which mixes them. */
export function placesNearFirst(places: GeocodeResult[], area: LatLng | null): GeocodeResult[] {
  if (!area) return places;
  const isNear = (place: GeocodeResult) => haversineMeters(area, place) <= NEAR_AREA_M;
  return [...places.filter(isNear), ...places.filter((place) => !isNear(place))];
}
