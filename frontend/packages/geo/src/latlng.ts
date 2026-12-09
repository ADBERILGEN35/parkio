/** A WGS84 coordinate pair shared by web and mobile map surfaces. */
export interface LatLng {
  lat: number;
  lng: number;
}

/** True only for a finite, complete coordinate pair. */
export function isValidLatLng(
  lat: number | null | undefined,
  lng: number | null | undefined,
): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng)
  );
}

/**
 * The same meridian within [-180, 180]. A map that renders world copies reports a centre such as
 * 387.1 after the user pans across one; the parking APIs accept only the canonical range.
 */
export function wrapLongitude(lng: number): number {
  if (!Number.isFinite(lng) || (lng >= -180 && lng <= 180)) return lng;
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

/** Latitude is clamped to the Web-Mercator drawable range; longitude wraps. */
export function clampLatitude(lat: number): number {
  return Math.max(-85.05112878, Math.min(85.05112878, lat));
}
