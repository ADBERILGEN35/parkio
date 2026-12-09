import { ledgerAmount } from '../ledgerAmount';

describe('points ledger amount', () => {
  it('shows a zero-point penalty as a plain 0', () => {
    expect(ledgerAmount({ direction: 'DEDUCTED', points: 0 })).toEqual({ text: '0', tone: 'neutral' });
    expect(ledgerAmount({ direction: 'EARNED', points: 0 })).toEqual({ text: '0', tone: 'neutral' });
  });

  it('signs earned and lost points', () => {
    expect(ledgerAmount({ direction: 'EARNED', points: 5 })).toEqual({ text: '+5', tone: 'earned' });
    expect(ledgerAmount({ direction: 'DEDUCTED', points: 25 })).toEqual({ text: '−25', tone: 'lost' });
    expect(ledgerAmount({ direction: 'DEDUCTED', points: -15 })).toEqual({ text: '−15', tone: 'lost' });
  });
});
