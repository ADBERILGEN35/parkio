/**
 * How far and for how many community spots the map asks, at every level: the server's defaults, as
 * on the web (MM-8). No service enforces the limits of a level, and a free spot that is hidden from
 * a new driver helps nobody.
 */
export const COMMUNITY_SEARCH_RADIUS_METERS = 1000;
export const COMMUNITY_SEARCH_RESULT_LIMIT = 10;

/** The one step wider that an empty map offers (PG-7), and the zoom at which a phone shows it all. */
export const WIDER_SEARCH_RADIUS_METERS = 5000;
export const WIDER_SEARCH_ZOOM = 11;
