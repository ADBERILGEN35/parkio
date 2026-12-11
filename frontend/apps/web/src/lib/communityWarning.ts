import { isCommunityWarning, type CommunityWarning } from '@parkio/types';
import type { TFunction } from 'i18next';

/**
 * C4 / D-B1: after one negative report a published spot stays listed and claimable, with a warning
 * (`PublicSpot.communityWarning`). Read it here on every surface that shows a spot (the map marker,
 * the result card, the sheet and the detail page), so all of them agree on what counts as a warning.
 */

/**
 * The warning of `spot` that this build knows, or null: none, an older server without the field,
 * and a value a newer server added (shown as no warning until this build knows it).
 */
export function spotCommunityWarning(spot: { communityWarning?: string | null }): CommunityWarning | null {
  return isCommunityWarning(spot.communityWarning) ? spot.communityWarning : null;
}

/**
 * The warning in words, from the `common` namespace: `short` for a badge or a marker's name ("May be
 * taken"), `sentence` for a card, the sheet or the detail page ("A driver reported that…").
 */
export function communityWarningText(
  warning: CommunityWarning,
  t: TFunction,
  form: 'short' | 'sentence' = 'short',
): string {
  return t(`communityWarning.${form}.${warning}`, { ns: 'common' });
}
