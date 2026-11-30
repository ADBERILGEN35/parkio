import { isParkioApiError } from '@parkio/api-client';

export type SavedPlaceFailure = 'favouriteLimit' | 'alreadyGone' | 'failed';

/** The rows user-service reports gone. Its other 404s (a feature turned off) are plain failures. */
const GONE_CODES = new Set(['SAVED_PLACE_NOT_FOUND', 'FAVOURITE_DESTINATION_NOT_FOUND', 'FAVOURITE_PARKING_NOT_FOUND']);

/**
 * What a failed saved place, favourite or recent action means for the user (#684 review). The
 * favourites limit has its own copy, since retrying cannot succeed. A row that is already gone
 * refreshes its list instead of asking the user to try again. Anything else, including the 409s
 * user-service answers when two writes race, can succeed on a retry.
 */
export function savedPlaceFailure(error: unknown): SavedPlaceFailure {
  if (!isParkioApiError(error)) return 'failed';
  if (error.code === 'FAVOURITE_LIMIT_EXCEEDED') return 'favouriteLimit';
  if (GONE_CODES.has(error.code)) return 'alreadyGone';
  return 'failed';
}
