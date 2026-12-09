/** The smallest move that offers "search this area", and the share of the view width above it (as on the web map). */
export const SEARCH_AREA_MIN_DISTANCE_M = 250;
export const SEARCH_AREA_VIEW_WIDTH_SHARE = 0.15;

const EARTH_CIRCUMFERENCE_M = 40_075_016.686;
/** MapLibre's world is 512 CSS pixels wide at zoom 0. */
const WORLD_SIZE_PX = 512;

/** Width of the visible map in metres at this latitude and zoom, for a view this many CSS pixels wide. */
export function visibleWidthMeters(lat: number, zoom: number, widthPx: number): number {
  const metresPerPixel = (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / (WORLD_SIZE_PX * 2 ** zoom);
  return metresPerPixel * widthPx;
}

/**
 * How far the view must settle from the searched centre before "search this area" is offered:
 * max(250 m, 15 % of the visible width), so a small drag at city zoom does not offer it. Without
 * a known zoom the minimum applies.
 */
export function searchAreaThresholdMeters(lat: number, zoom: number | null, widthPx: number): number {
  if (zoom === null || !Number.isFinite(zoom) || widthPx <= 0) return SEARCH_AREA_MIN_DISTANCE_M;
  return Math.max(SEARCH_AREA_MIN_DISTANCE_M, SEARCH_AREA_VIEW_WIDTH_SHARE * visibleWidthMeters(lat, zoom, widthPx));
}
