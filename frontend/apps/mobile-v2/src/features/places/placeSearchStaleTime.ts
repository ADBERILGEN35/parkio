/**
 * The server answers an empty list also when its geocoding provider is down, so only an answer
 * with places is reused; the same words typed again ask again.
 */
export function placeSearchStaleTime(query: { state: { data?: unknown } }): number {
  const data = query.state.data;
  return Array.isArray(data) && data.length > 0 ? 5 * 60_000 : 0;
}
