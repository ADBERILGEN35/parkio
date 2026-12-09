import { PARKING_STATUSES, type ParkingStatus } from '@parkio/types';
import { nearbySearchSchema } from '@parkio/validation';
import {
  DEFAULT_MUNICIPAL_RADIUS_METERS,
  clampMunicipalRadiusMeters,
  isValidMunicipalRadiusMeters,
} from './municipalDiscoveryRadius';
import { EMPTY_FILTERS, availableSorts, type SpotFilters, type SpotSort } from './spotDiscovery';

/**
 * The search the map page shows, kept in the URL beside the layer and facility filters of
 * `mapDiscoveryUrlState`: Back from a detail page, a reload and a shared link open the same map.
 *
 * `center` is only ever a point the user chose: a place from the search, a point on the map,
 * typed coordinates. A search around the device's own position has no `center`: the position
 * must not travel in a link, and the page asks the browser for it again.
 */
export type MapSearchUrlState = {
  center: { lat: number; lng: number; label: string | null } | null;
  /** Community radius and result limit of the coordinate form; undefined is the server default. */
  radius: number | undefined;
  limit: number | undefined;
  municipalRadiusMeters: number;
  sort: SpotSort | null;
  filters: SpotFilters;
  spotId: string | null;
  facilityId: string | null;
};

export const MAP_SEARCH_QUERY_KEYS = {
  lat: 'lat',
  lng: 'lng',
  place: 'place',
  radius: 'radius',
  limit: 'limit',
  municipalRadius: 'municipalRadius',
  sort: 'sort',
  statuses: 'statuses',
  legalOnly: 'legal',
  spot: 'spot',
  facility: 'facility',
} as const;

const OWN_KEYS = new Set<string>(Object.values(MAP_SEARCH_QUERY_KEYS));
const MAX_LABEL_LENGTH = 120;
const MAX_ID_LENGTH = 100;

const pointSchema = nearbySearchSchema.pick({ lat: true, lng: true });

function isParkingStatus(value: string): value is ParkingStatus {
  return (PARKING_STATUSES as readonly string[]).includes(value);
}

/** The zero-width non-joiner and joiner: Persian or Indic words and emoji sequences need them. */
const JOINERS = new Set([String.fromCharCode(0x200c), String.fromCharCode(0x200d)]);

/**
 * The label is shown as it stands in the URL, which anyone can write. Control and format
 * characters, the bidirectional overrides among them, could reorder the text around it;
 * only the two joiners, which cannot, are kept.
 */
function cleanLabel(value: string): string {
  const visible = value
    .replace(/[\p{Cc}\p{Cf}]/gu, (character) => (JOINERS.has(character) ? character : ''))
    .trim();
  return [...visible].slice(0, MAX_LABEL_LENGTH).join('').trimEnd();
}

/** Reads the search from a URL. Anything missing, malformed or out of range is left out. */
export function parseMapSearchUrlState(searchParams: URLSearchParams): MapSearchUrlState {
  const text = (key: string) => searchParams.get(key)?.trim() ?? '';
  const id = (key: string) => {
    const value = text(key);
    return value !== '' && value.length <= MAX_ID_LENGTH && !/\s/.test(value) ? value : null;
  };

  const point = pointSchema.safeParse({
    lat: text(MAP_SEARCH_QUERY_KEYS.lat),
    lng: text(MAP_SEARCH_QUERY_KEYS.lng),
  });
  const label = cleanLabel(searchParams.get(MAP_SEARCH_QUERY_KEYS.place) ?? '');
  const radius = nearbySearchSchema.shape.radius.safeParse(text(MAP_SEARCH_QUERY_KEYS.radius));
  const limit = nearbySearchSchema.shape.limit.safeParse(text(MAP_SEARCH_QUERY_KEYS.limit));
  const municipalRadius = Number(text(MAP_SEARCH_QUERY_KEYS.municipalRadius) || Number.NaN);
  const sort = text(MAP_SEARCH_QUERY_KEYS.sort);
  const chosen = new Set(text(MAP_SEARCH_QUERY_KEYS.statuses).split(','));
  const spotId = id(MAP_SEARCH_QUERY_KEYS.spot);

  return {
    center: point.success ? { ...point.data, label: label === '' ? null : label } : null,
    radius: radius.success ? radius.data : undefined,
    limit: limit.success ? limit.data : undefined,
    municipalRadiusMeters: isValidMunicipalRadiusMeters(municipalRadius)
      ? clampMunicipalRadiusMeters(municipalRadius)
      : DEFAULT_MUNICIPAL_RADIUS_METERS,
    sort: availableSorts(true).find((option) => option === sort) ?? null,
    filters: {
      ...EMPTY_FILTERS,
      statuses: PARKING_STATUSES.filter((status) => isParkingStatus(status) && chosen.has(status)),
      legalOnly: text(MAP_SEARCH_QUERY_KEYS.legalOnly) === '1',
    },
    spotId,
    // One selection at a time, as on the page.
    facilityId: spotId === null ? id(MAP_SEARCH_QUERY_KEYS.facility) : null,
  };
}

/**
 * Writes the search into a copy of `searchParams`. Entries of other owners keep their order;
 * the search's own entries follow them in a fixed order, and defaults are left out.
 */
export function serializeMapSearchUrlState(
  searchParams: URLSearchParams,
  state: MapSearchUrlState,
): URLSearchParams {
  const next = new URLSearchParams();
  for (const [key, value] of searchParams.entries()) {
    if (!OWN_KEYS.has(key)) next.append(key, value);
  }
  const put = (key: string, value: string | number | null | undefined) => {
    if (value !== null && value !== undefined && value !== '') next.append(key, String(value));
  };

  if (state.center) {
    put(MAP_SEARCH_QUERY_KEYS.lat, state.center.lat);
    put(MAP_SEARCH_QUERY_KEYS.lng, state.center.lng);
    put(MAP_SEARCH_QUERY_KEYS.place, cleanLabel(state.center.label ?? ''));
  }
  put(MAP_SEARCH_QUERY_KEYS.radius, state.radius);
  put(MAP_SEARCH_QUERY_KEYS.limit, state.limit);
  if (state.municipalRadiusMeters !== DEFAULT_MUNICIPAL_RADIUS_METERS) {
    put(MAP_SEARCH_QUERY_KEYS.municipalRadius, state.municipalRadiusMeters);
  }
  put(MAP_SEARCH_QUERY_KEYS.sort, state.sort);
  put(
    MAP_SEARCH_QUERY_KEYS.statuses,
    PARKING_STATUSES.filter((status) => state.filters.statuses.includes(status)).join(','),
  );
  if (state.filters.legalOnly) put(MAP_SEARCH_QUERY_KEYS.legalOnly, '1');
  put(MAP_SEARCH_QUERY_KEYS.spot, state.spotId);
  if (state.spotId === null) put(MAP_SEARCH_QUERY_KEYS.facility, state.facilityId);

  return next;
}

/**
 * What a link from the map to a detail page keeps in its history entry, never in its URL:
 * the map's query string, for the page's link back to the map, and the distance the map showed.
 * A copied link carries neither, so nobody is shown the distance of the person who sent it.
 */
export type MapLinkState = { mapSearch: string; distanceMeters: number | null };

const MAX_SEARCH_LENGTH = 2_000;

function validDistance(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function mapLinkState(mapSearch: string, distanceMeters?: number | null): MapLinkState {
  return { mapSearch, distanceMeters: validDistance(distanceMeters) };
}

/** Reads a history entry's state, which can be anything: another page's, or nothing at all. */
export function readMapLinkState(state: unknown): MapLinkState {
  const value: { mapSearch?: unknown; distanceMeters?: unknown } =
    typeof state === 'object' && state !== null ? state : {};
  const { mapSearch } = value;
  return {
    mapSearch:
      typeof mapSearch === 'string' && mapSearch.startsWith('?') && mapSearch.length <= MAX_SEARCH_LENGTH
        ? mapSearch
        : '',
    distanceMeters: validDistance(value.distanceMeters),
  };
}
