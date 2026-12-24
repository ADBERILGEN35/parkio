import { DEFAULT_MAP_CENTER, haversineMeters, type LatLng } from '@parkio/geo';

/**
 * The cities whose car parks the server knows, each with the distance from its centre that takes in the
 * whole province: Bergama and Çeşme, Silivri and Şile.
 */
const COVERED: [center: LatLng, reachMeters: number][] = [
  [DEFAULT_MAP_CENTER, 100_000],
  [{ lat: 41.0082, lng: 28.9784 }, 70_000],
];

/** Whether a place is so far from İzmir and İstanbul that no car park can be found around it. */
export const outsideCoveredCities = (place: LatLng): boolean =>
  COVERED.every(([center, reachMeters]) => haversineMeters(center, place) > reachMeters);
