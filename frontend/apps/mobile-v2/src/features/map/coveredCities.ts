import { DEFAULT_MAP_CENTER, haversineMeters, type LatLng } from '@parkio/geo';

/** İzmir and İstanbul, the cities whose car parks the app knows, each with its whole province. */
const COVERED_CITIES: { center: LatLng; radiusMeters: number }[] = [
  { center: DEFAULT_MAP_CENTER, radiusMeters: 100_000 },
  { center: { lat: 41.0082, lng: 28.9784 }, radiusMeters: 80_000 },
];

/** So far from both that no wider search reaches a car park (PG-7). */
export function isFarFromCoveredCities(place: LatLng): boolean {
  return COVERED_CITIES.every(
    ({ center, radiusMeters }) => haversineMeters(place, center) > radiusMeters,
  );
}
