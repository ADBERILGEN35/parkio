import { haversineMeters } from '@parkio/geo';
import type { GeocodeResult } from '@parkio/types';

type PlaceText = Pick<GeocodeResult, 'primary' | 'secondary' | 'province'>;
type PlaceHit = Pick<
  GeocodeResult,
  'primary' | 'secondary' | 'province' | 'displayName' | 'lat' | 'lng' | 'kind'
>;

/** Turkish lower case by hand, as in upperCase.ts: the engine's Intl data is not relied on. */
function folded(text: string): string {
  return text.replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase();
}

function sameText(a: string, b: string): boolean {
  return folded(a) === folded(b);
}

/**
 * The line under a place name: the provider's own line, then the province when neither the line
 * nor the name has it. The provider's line names only the town where there is one ("Çeşme"), and
 * many provinces have a town or district called "Merkez".
 */
export function placeSecondaryLine(place: PlaceText): string {
  const line = providerLine(place);
  const province = (place.province ?? '').trim();
  const named = [...place.primary.split(','), ...line.split(',')];
  if (!province || named.some((part) => sameText(part.trim(), province))) {
    return line;
  }
  return line ? `${line}, ${province}` : province;
}

/**
 * The provider can repeat the name in its line ("Alsancak Mahallesi" over "Alsancak Mahallesi,
 * İzmir"), so a leading copy of the whole name, also one with a comma in it, is left out; the rest
 * of the line stays as the provider sent it.
 */
function providerLine(place: PlaceText): string {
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

/** Hits that read the same and lie this close together are one place sent more than once. */
const SAME_PLACE_METERS = 300;

export interface PlaceRow<T extends PlaceHit> {
  place: T;
  /** The line under the name; the full address when another row would read the same. */
  line: string;
}

function rowKey(primary: string, line: string): string {
  return `${folded(primary.trim())}|${folded(line)}`;
}

/**
 * One row per place (VM-N3). The provider can send the same name and line several times ("Alsancak
 * Gar" five times): hits that read the same and lie close together are one place, and the first is
 * kept. Hits that read the same but lie apart stay, each with its full address as the line, so the
 * user can tell them apart.
 *
 * A car park that Parkio lists says so in front of its line, as on the web: "Otopark · İzmir".
 */
export function placeRows<T extends PlaceHit>(places: readonly T[], carParkWord: string): PlaceRow<T>[] {
  const kept: { place: T; key: string; line: string }[] = [];
  for (const place of places) {
    const line = placeSecondaryLine(place);
    const key = rowKey(place.primary, line);
    const repeated = kept.some(
      (row) =>
        row.key === key &&
        haversineMeters({ lat: row.place.lat, lng: row.place.lng }, { lat: place.lat, lng: place.lng }) <=
          SAME_PLACE_METERS,
    );
    if (!repeated) kept.push({ place, key, line });
  }
  const ownLine = ({ place, key, line }: (typeof kept)[number]): string => {
    if (kept.filter((row) => row.key === key).length < 2) return line;
    return placeSecondaryLine({ primary: place.primary, secondary: place.displayName ?? '' }) || line;
  };
  return kept.map((row) => {
    const line = ownLine(row);
    const isCarPark = row.place.kind === 'CAR_PARK';
    return { place: row.place, line: isCarPark ? [carParkWord, line].filter(Boolean).join(' · ') : line };
  });
}
