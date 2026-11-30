import { removeJson } from '@/services/jsonStore';

/** Recent place searches (max 6) persist under this key. They belong to the signed-in user (#685). */
export const RECENT_SEARCHES_KEY = 'recent-searches';

export function clearRecentSearches(): Promise<void> {
  return removeJson(RECENT_SEARCHES_KEY);
}
