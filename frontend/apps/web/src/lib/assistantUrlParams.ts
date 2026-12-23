/**
 * The assistant's URL parameters by name. Apart from `assistantUrlState`, which reads and writes them:
 * a map page without the assistant only takes them out of its address, and loads nothing more for that.
 */
export const ASSISTANT_QUERY_KEYS = {
  destLat: 'destLat',
  destLng: 'destLng',
  destLabel: 'destLabel',
  destSource: 'destSource',
  destProvider: 'destProvider',
  destPlaceId: 'destPlaceId',
  destSubtitle: 'destSubtitle',
  candidate: 'candidate',
} as const;

const MANAGED = new Set<string>(Object.values(ASSISTANT_QUERY_KEYS));

export function stripAssistantUrlParams(searchParams: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams();
  for (const [key, value] of searchParams) {
    if (!MANAGED.has(key)) next.append(key, value);
  }
  return next;
}
