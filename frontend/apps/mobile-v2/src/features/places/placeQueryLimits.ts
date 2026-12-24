/**
 * The lengths a place search may have; the server refuses any other (400), and asking again cannot help.
 * Search boxes take no more, and a longer address in the share form is not searched for.
 */
const PLACE_QUERY_MIN_LENGTH = 3;
export const PLACE_QUERY_MAX_LENGTH = 256;

/** Whether the server searches for a text; expects it trimmed. */
export function isSearchablePlaceQuery(trimmed: string): boolean {
  return trimmed.length >= PLACE_QUERY_MIN_LENGTH && trimmed.length <= PLACE_QUERY_MAX_LENGTH;
}
