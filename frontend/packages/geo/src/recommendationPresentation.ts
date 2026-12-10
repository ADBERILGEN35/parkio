import type { ParkingCandidate, ParkingStatus, RecommendationReasonCode } from '@parkio/types';

/**
 * Translation keys for the assistant's recommendation cards, shared by web (namespace `map`) and
 * mobile. The strings live in each app under these keys.
 */

/** Key per reason code the server gives for a candidate. */
export const RECOMMENDATION_REASON_KEYS: Readonly<Record<RecommendationReasonCode, string>> = {
  CLOSE_TO_DESTINATION: 'assistant.reasons.closeToDestination',
  LIVE_AVAILABILITY: 'assistant.reasons.liveAvailability',
  HIGH_CAPACITY: 'assistant.reasons.highCapacity',
  STATIC_INVENTORY: 'assistant.reasons.staticInventory',
  COMMUNITY_FRESH: 'assistant.reasons.communityFresh',
  INVENTORY_DEGRADED: 'assistant.reasons.inventoryDegraded',
  FAVOURITE: 'assistant.reasons.favourite',
  HIGH_CONFIDENCE: 'assistant.reasons.highConfidence',
};

/** The key of a reason code, or null for one this build does not know. */
export function recommendationReasonKey(code: string): string | null {
  return Object.prototype.hasOwnProperty.call(RECOMMENDATION_REASON_KEYS, code)
    ? RECOMMENDATION_REASON_KEYS[code as RecommendationReasonCode]
    : null;
}

/*
 * parking-service writes an English placeholder as the title of a candidate that has no name of
 * its own: "Community parking" for a spot without address or description, and for a facility
 * without a name or operator its type in lower case ("on street", "off street", "unknown") or
 * "Municipal facility".
 */
const COMMUNITY_TITLE_PLACEHOLDERS: Readonly<Record<string, string>> = {
  'community parking': 'assistant.titleFallback.community',
};
const MUNICIPAL_TITLE_PLACEHOLDERS: Readonly<Record<string, string>> = {
  'municipal facility': 'assistant.titleFallback.municipal',
  unknown: 'assistant.titleFallback.municipal',
  'on street': 'assistant.titleFallback.onStreet',
  'off street': 'assistant.titleFallback.offStreet',
};

/**
 * The key to show instead of a candidate's title when the title is the server's English
 * placeholder; null when the title is a real name (address, description, facility or operator
 * name), which is shown as it is.
 */
export function recommendationTitleKey(
  candidate: Pick<ParkingCandidate, 'channel' | 'title'>,
): string | null {
  const placeholders =
    candidate.channel === 'COMMUNITY_SPOT'
      ? COMMUNITY_TITLE_PLACEHOLDERS
      : candidate.channel === 'MUNICIPAL_FACILITY'
        ? MUNICIPAL_TITLE_PLACEHOLDERS
        : null;
  const title = (candidate.title ?? '').trim().toLowerCase();
  if (!placeholders || !Object.prototype.hasOwnProperty.call(placeholders, title)) return null;
  return placeholders[title];
}

const COMMUNITY_STATUS_KEYS: Readonly<Partial<Record<ParkingStatus, string>>> = {
  ACTIVE: 'assistant.communityStatus.active',
  VERIFIED: 'assistant.communityStatus.verified',
  SUSPICIOUS: 'assistant.communityStatus.suspicious',
};

/**
 * The key for a community candidate's `availability.communityStatus`, which carries the spot's
 * raw status name; null for a status a recommendation does not show (or does not know), which
 * then shows no status line rather than the enum name.
 */
export function recommendationCommunityStatusKey(status: string | null | undefined): string | null {
  if (!status || !Object.prototype.hasOwnProperty.call(COMMUNITY_STATUS_KEYS, status)) return null;
  return COMMUNITY_STATUS_KEYS[status as ParkingStatus] ?? null;
}
