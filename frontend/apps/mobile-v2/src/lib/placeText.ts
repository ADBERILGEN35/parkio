import type { GeocodeResult } from '@parkio/types';

type PlaceText = Pick<GeocodeResult, 'primary' | 'secondary'>;

/** Turkish lower case by hand, as in upperCase.ts: the engine's Intl data is not relied on. */
function folded(text: string): string {
  return text.replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase();
}

function sameText(a: string, b: string): boolean {
  return folded(a) === folded(b);
}

/**
 * The line under a place name. The provider can repeat the name there ("Alsancak Mahallesi" over
 * "Alsancak Mahallesi, İzmir"), so a leading copy of the name is left out.
 */
export function placeSecondaryLine(place: PlaceText): string {
  const primary = place.primary.trim();
  const parts = (place.secondary ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (primary && parts.length > 0 && sameText(parts[0]!, primary)) {
    parts.shift();
  }
  return parts.join(', ');
}

/** Name and the line under it, as one text: "Alsancak Mahallesi, İzmir". */
export function placeFullText(place: PlaceText): string {
  return [place.primary.trim(), placeSecondaryLine(place)].filter(Boolean).join(', ');
}
