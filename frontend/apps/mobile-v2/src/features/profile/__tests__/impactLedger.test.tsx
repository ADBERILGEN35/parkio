import { screen } from '@testing-library/react-native';
import type { PointTransactionEntry } from '@parkio/types';
import { en, tr } from '@/i18n/translations';
import { gamificationApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import ImpactScreen from '../../../../app/(main)/impact';
import { ledgerRefund } from '../ledgerAmount';

jest.mock('@/services/api', () => ({
  gamificationApi: {
    getMyLevel: jest.fn(),
    getMyPoints: jest.fn(),
    getMyAccessPolicy: jest.fn(),
    getLevels: jest.fn(),
  },
}));

const api = gamificationApi as unknown as Record<string, jest.Mock>;
const NOW = Date.now();
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function entry(overrides: Partial<PointTransactionEntry>): PointTransactionEntry {
  return {
    sourceType: 'PARKING_UPLOAD',
    direction: 'EARNED',
    points: 10,
    relatedSpotId: null,
    createdAt: minutesAgo(5),
    ...overrides,
  };
}

function renderLedger(rows: PointTransactionEntry[]) {
  api.getMyLevel.mockResolvedValue({
    userId: 'user-1',
    currentLevel: 2,
    totalPoints: 120,
    currentLevelMinPoints: 100,
    nextLevelMinPoints: 250,
    pointsToNextLevel: 130,
  });
  api.getMyPoints.mockResolvedValue({ userId: 'user-1', totalPoints: 120, recentTransactions: rows });
  api.getMyAccessPolicy.mockResolvedValue({
    currentLevel: 2,
    searchRadiusMeters: 1200,
    resultLimit: 20,
    dailyViewLimit: 40,
    verifiedSpotPriority: false,
    notificationPriority: false,
  });
  api.getLevels.mockResolvedValue([]);
  renderWithProviders(<ImpactScreen />);
}

/**
 * GAM-03 (C16): a refund row keeps the penalty's (or the reward's) source with the opposite
 * direction. It reads as a refund, not as a second penalty or a new reward.
 */
describe('refund rows in the points history', () => {
  beforeEach(() => jest.clearAllMocks());

  it('names a refunded penalty and a reversed reward as such', async () => {
    renderLedger([
      entry({ sourceType: 'PENALTY_FAKE', direction: 'EARNED', points: 25, refund: true, createdAt: minutesAgo(2) }),
      entry({ sourceType: 'PARKING_CLAIMED', direction: 'DEDUCTED', points: 10, refund: true, createdAt: minutesAgo(3) }),
      entry({ sourceType: 'PENALTY_FAKE', direction: 'DEDUCTED', points: 25, createdAt: minutesAgo(60) }),
    ]);

    expect(await screen.findByText(/^Ceza iade edildi · /)).toBeTruthy();
    expect(screen.getByText(/^Ödül geri alındı · /)).toBeTruthy();
    expect(screen.getAllByText('Ceza: sahte içerik')).toHaveLength(2);
    expect(screen.getByText('+25')).toBeTruthy();
    expect(screen.getByText('−10')).toBeTruthy();
    expect(screen.getByText('−25')).toBeTruthy();
  });

  it('marks nothing on a row from an older server or an ordinary row', async () => {
    renderLedger([entry({}), entry({ sourceType: 'PENALTY_SPAM', direction: 'DEDUCTED', points: 15, refund: false })]);

    expect(await screen.findByText('Park yeri paylaşıldı')).toBeTruthy();
    expect(screen.queryByText(/Ceza iade edildi|Ödül geri alındı/)).toBeNull();
  });

  it('tells the two kinds apart by direction', () => {
    expect(ledgerRefund(entry({ direction: 'EARNED', refund: true }))).toBe('penaltyRefunded');
    expect(ledgerRefund(entry({ direction: 'DEDUCTED', refund: true }))).toBe('rewardReversed');
    expect(ledgerRefund(entry({ direction: 'EARNED' }))).toBeNull();
    expect(tr['impact.refund.penaltyRefunded']).toBe('Ceza iade edildi');
    expect(en['impact.refund.penaltyRefunded']).toBe('Penalty refunded');
    expect(en['impact.refund.rewardReversed']).toBe('Reward reversed');
  });

  // MPROF-10: one stop per row and per tile, with the unit spoken.
  it('reads a row as its source, time and points in words, and a tile as value and name', async () => {
    renderLedger([
      entry({ sourceType: 'PENALTY_FAKE', direction: 'EARNED', points: 25, refund: true, createdAt: minutesAgo(2) }),
      entry({ sourceType: 'PENALTY_SPAM', direction: 'DEDUCTED', points: 15, createdAt: minutesAgo(3) }),
      entry({ sourceType: 'PENALTY_ILLEGAL_RISK', direction: 'DEDUCTED', points: 0, createdAt: minutesAgo(4) }),
    ]);

    expect(await screen.findByLabelText(/^Ceza: sahte içerik, Ceza iade edildi · .+, 25 puan kazanıldı$/)).toBeTruthy();
    expect(screen.getByLabelText(/^Ceza: spam, .+, 15 puan düşüldü$/)).toBeTruthy();
    expect(screen.getByLabelText(/^Ceza: reddedilen paylaşım, .+, 0 puan$/)).toBeTruthy();
    expect(await screen.findByLabelText('20 sonuç')).toBeTruthy();
    expect(screen.getByLabelText('40 günlük görüntüleme')).toBeTruthy();
    expect(screen.getByLabelText(/ yarıçap$/)).toBeTruthy();
    expect(screen.getByLabelText('Seviye ilerlemesi')).toBeTruthy();
    expect(en['impact.ledger.earned']).toBe('{points} points earned');
  });
});
