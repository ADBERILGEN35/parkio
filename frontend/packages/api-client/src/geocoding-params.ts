/**
 * The point a place search should prefer (#811): the centre of the map the user is looking at.
 * The server ranks places within about 50 km of it higher and still returns places elsewhere.
 */
export interface GeocodeNearPoint {
  lat: number;
  lng: number;
}

/**
 * Query params shared by the authenticated and public geocoding searches. `lat`/`lng` go only as
 * a valid pair (the server rejects half a pair or an invalid coordinate with 400), rounded to one
 * decimal (about 10 km). That is all a 50 km preference needs, and the point may be the user's
 * own position or saved home, so nothing finer leaves the device.
 */
export function geocodingSearchParams(
  query: string,
  limit: number | undefined,
  near: GeocodeNearPoint | null | undefined,
): Record<string, string | number> {
  const params: Record<string, string | number> = { q: query };
  if (limit !== undefined) params.limit = limit;
  if (near && isValidCoordinate(near.lat, near.lng)) {
    params.lat = roundToTenthOfADegree(near.lat);
    params.lng = roundToTenthOfADegree(near.lng);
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

/** One decimal place: about 10 km. `+ 0` turns -0 into 0, so `-0.04` is sent as `0`. */
function roundToTenthOfADegree(value: number): number {
  return Math.round(value * 10) / 10 + 0;
}
