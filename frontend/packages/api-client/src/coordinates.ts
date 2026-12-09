/**
 * The same meridian within [-180, 180]. Maps that render world copies report a centre such as
 * 387.1 after the user pans across one; nearby endpoints accept only the canonical range.
 * In-range and non-finite values are returned unchanged.
 */
export function wrapLongitude(lng: number): number {
  if (!Number.isFinite(lng) || (lng >= -180 && lng <= 180)) return lng;
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}
