import { isValidLatLng, type LatLng } from '@parkio/geo';

/**
 * The area a place search prefers (#811), to one decimal like the request itself (about 10 km):
 * a small move of the map is then the same search, and nothing finer enters the cache key.
 */
export function placeSearchArea(near: LatLng | null | undefined): LatLng | null {
  if (!near || !isValidLatLng(near.lat, near.lng)) return null;
  const tenth = (value: number) => Math.round(value * 10) / 10 + 0;
  return { lat: tenth(near.lat), lng: tenth(near.lng) };
}
