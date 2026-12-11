import type { PointTransactionEntry } from '@parkio/types';

export type LedgerTone = 'earned' | 'lost' | 'neutral';

/**
 * The signed amount of a points ledger row. A penalty rule may be worth zero points: that row
 * reads "0", neither a red "−0" nor a green "+0".
 */
export function ledgerAmount(entry: Pick<PointTransactionEntry, 'direction' | 'points'>): {
  text: string;
  tone: LedgerTone;
} {
  const points = Math.abs(entry.points);
  if (points === 0) return { text: '0', tone: 'neutral' };
  return entry.direction === 'EARNED'
    ? { text: `+${points}`, tone: 'earned' }
    : { text: `−${points}`, tone: 'lost' };
}

/** What a refund row gives or takes back (C16); null for an ordinary row or an older server's. */
export type LedgerRefund = 'penaltyRefunded' | 'rewardReversed';

/**
 * A refund row keeps the source of what it undoes with the opposite direction: points EARNED under
 * a penalty's source give a penalty back (an accepted appeal), points DEDUCTED under a reward's
 * source take a reward back (an undone claim).
 */
export function ledgerRefund(entry: Pick<PointTransactionEntry, 'direction' | 'refund'>): LedgerRefund | null {
  if (entry.refund !== true) return null;
  return entry.direction === 'EARNED' ? 'penaltyRefunded' : 'rewardReversed';
}
