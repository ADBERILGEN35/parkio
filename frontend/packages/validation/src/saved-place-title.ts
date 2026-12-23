import type { SavedPlace, SavedPlaceNames } from '@parkio/types';

/** The words the server puts into `label` when a home or a work place has none of its own. */
const SERVER_NAMES: SavedPlaceNames = { HOME: 'Home', WORK: 'Work' };

/**
 * What to call a saved place: the label the user gave it, or the word of the app for a home or a work
 * place without one (D-P3).
 */
export function savedPlaceTitle(
  place: Pick<SavedPlace, 'kind' | 'label' | 'labelIsDefault'>,
  names: SavedPlaceNames = SERVER_NAMES,
): string {
  const label = place.label.trim();
  if (place.kind === 'CUSTOM') return label;
  return place.labelIsDefault || !label ? names[place.kind] : label;
}
