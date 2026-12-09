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
 * "Alsancak Mahallesi, İzmir"), so a leading copy of the whole name, also one with a comma in it,
 * is left out; the rest of the line stays as the provider sent it.
 */
export function placeSecondaryLine(place: PlaceText): string {
  const primary = place.primary.trim();
  const line = (place.secondary ?? '').trim();
  if (!primary || !sameText(line.slice(0, primary.length), primary)) {
    return line;
  }
  const rest = line.slice(primary.length);
  // Only a whole name: "Alsancak" does not repeat in "Alsancak Mahallesi, İzmir".
  if (rest.length > 0 && !/^\s*,/.test(rest)) {
    return line;
  }
  return rest.replace(/^\s*,\s*/, '');
}

/** Name and the line under it, as one text: "Alsancak Mahallesi, İzmir". */
export function placeFullText(place: PlaceText): string {
  return [place.primary.trim(), placeSecondaryLine(place)].filter(Boolean).join(', ');
}
