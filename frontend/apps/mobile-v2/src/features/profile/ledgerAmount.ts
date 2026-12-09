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
