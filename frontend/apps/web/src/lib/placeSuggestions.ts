import { haversineMeters, isValidLatLng, type LatLng } from '@parkio/geo';
import type { GeocodeResult } from '@parkio/types';

/**
 * Suggestions within this distance of the visible map's centre count as "in the area the user is
 * looking at" and are listed first (#811). Wide enough for a metropolitan area such as İzmir.
 */
export const NEARBY_PLACE_RADIUS_METERS = 50_000;

/**
 * Two suggestions with the same name and area this close together are one place that the provider
 * returned twice, such as an OpenStreetMap way and a node for the same pier (#811).
 */
export const DUPLICATE_PLACE_RADIUS_METERS = 1_000;

/** Case- and space-insensitive text, with Turkish case folding (İ/i, I/ı). */
const fold = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');

/**
 * The second line of a suggestion: its town and province ("Derik, Mardin"), so that places of one
 * name can be told apart. An answer without a province, or whose town line already names it, reads
 * as it came; one without a town line shows the full address.
 */
export function placeAreaLabel(result: GeocodeResult): string {
  const { secondary, displayName } = result;
  if (!secondary) return displayName;
  const province = result.province?.trim();
  if (!province || secondary.split(',').some((part) => fold(part) === fold(province))) return secondary;
  return `${secondary}, ${province}`;
}

function labelKey(result: GeocodeResult): string {
  return `${fold(result.primary)}|${fold(result.secondary)}`;
}

function isRepeat(candidate: GeocodeResult, kept: readonly GeocodeResult[]): boolean {
  const key = labelKey(candidate);
  return kept.some(
    (other) =>
      other.id === candidate.id ||
      (labelKey(other) === key &&
        haversineMeters(other, candidate) <= DUPLICATE_PLACE_RADIUS_METERS),
  );
}

/**
 * Orders geocoding suggestions for the place search (#811):
 *
 * - drops a suggestion that repeats one already listed: the same provider id, or the same name and
 *   area within {@link DUPLICATE_PLACE_RADIUS_METERS}. Places that only share a name stay;
 * - when `near` (the visible map's centre) is a coordinate, lists the suggestions within
 *   {@link NEARBY_PLACE_RADIUS_METERS} of it first. Each group keeps the provider's order, which is
 *   its relevance order, so a far place the user typed exactly is still offered;
 * - returns at most `max` suggestions.
 *
 * The request carries the same point, so the server already asks the provider to prefer places
 * around it; this ordering still lists the nearby ones first when the provider's relevance order
 * mixes them with places elsewhere.
 */
export function rankPlaceSuggestions(
  results: readonly GeocodeResult[],
  near: LatLng | null | undefined,
  max: number,
): GeocodeResult[] {
  const unique: GeocodeResult[] = [];
  for (const result of results) {
    if (!isRepeat(result, unique)) unique.push(result);
  }

  if (!near || !isValidLatLng(near.lat, near.lng)) {
    return unique.slice(0, max);
  }

  const nearby: GeocodeResult[] = [];
  const elsewhere: GeocodeResult[] = [];
  for (const result of unique) {
    (haversineMeters(near, result) <= NEARBY_PLACE_RADIUS_METERS ? nearby : elsewhere).push(result);
  }
  return [...nearby, ...elsewhere].slice(0, max);
}
