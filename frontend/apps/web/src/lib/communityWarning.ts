import { isCommunityWarning, type CommunityWarning, type ParkingStatus } from '@parkio/types';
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
 * Whether the map lists the spot, so that its remaining time still means something: published and
 * confirmed or unreported, or suspicious through one report, which the server marks with a warning.
 * A suspicious spot whose warning is null has left the map, although its answer still carries
 * `expiresAt`. An answer without the field (the owner's own list, an older server) does not say so.
 */
export function isListedSpot(spot: { status: ParkingStatus; communityWarning?: string | null }): boolean {
  if (spot.status === 'SUSPICIOUS') return spot.communityWarning !== null;
  return spot.status === 'ACTIVE' || spot.status === 'VERIFIED';
}

/**
 * Whether the time of the spot's last change says how fresh it is ("Yeni", the check mark). A report,
 * a claim and the end of the listing change a spot too, and none of them confirms it.
 */
export function showsFreshness(spot: { status: ParkingStatus; communityWarning?: string | null }): boolean {
  return (spot.status === 'ACTIVE' || spot.status === 'VERIFIED') && !spot.communityWarning;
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
