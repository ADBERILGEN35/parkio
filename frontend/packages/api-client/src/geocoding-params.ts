/**
 * The point a place search should prefer (#811): usually the centre of the map the user is
 * looking at. The server ranks places within about 50 km of it higher and still returns places
 * elsewhere.
 */
export interface GeocodeNearPoint {
  lat: number;
  lng: number;
}

/**
 * Query params shared by the authenticated and public geocoding searches. `lat`/`lng` go only as
 * a valid pair (the server rejects half a pair or an invalid coordinate with 400), rounded to two
 * decimals (about 1 km): the precision the server keys its cache on, so a finer location would
 * only end up in logs.
 */
export function geocodingSearchParams(
  query: string,
  limit: number | undefined,
  near: GeocodeNearPoint | null | undefined,
): Record<string, string | number> {
  const params: Record<string, string | number> = { q: query };
  if (limit !== undefined) params.limit = limit;
  if (near && isValidCoordinate(near.lat, near.lng)) {
    params.lat = roundToKilometre(near.lat);
    params.lng = roundToKilometre(near.lng);
  }
  return params;
}

function isValidCoordinate(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function roundToKilometre(value: number): number {
  return Math.round(value * 100) / 100;
}
