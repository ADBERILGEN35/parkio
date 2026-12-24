import type { ParkingStatus, PublicSpot, SpotEndReason } from '@parkio/types';

type Share = Pick<PublicSpot, 'status' | 'endReason'>;

/** By name: the shared `isWithdrawnByOwner` would join the start-up files, which every visitor downloads. */
const WITHDRAWN: SpotEndReason = 'WITHDRAWN_BY_OWNER';

/** Waiting for its check, or published: any other spot is over. */
const WITHDRAWABLE: readonly ParkingStatus[] = [
  'PENDING_VALIDATION',
  'PENDING_REVIEW',
  'ACTIVE',
  'VERIFIED',
  'SUSPICIOUS',
];

/** Whether its owner took the spot back. Its status is `EXPIRED` then, but its time did not run out. */
export function isWithdrawn(spot: Share): boolean {
  return spot.endReason === WITHDRAWN;
}

/**
 * Whether its owner can take the spot back. A server that cannot do it yet does not send `endReason`
 * either, which a newer one always sends: then nothing is offered.
 */
export function canWithdraw(spot: Share): boolean {
  return spot.endReason !== undefined && WITHDRAWABLE.includes(spot.status);
}
