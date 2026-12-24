jest.mock('@/services/api', () => ({
  gamificationApi: {
    getLeaderboard: jest.fn(),
    getMyProgress: jest.fn(),
    getMyLevel: jest.fn(),
  },
}));

jest.mock('@/state/authStore', () => ({
  useAuthStore: (selector: (state: { user: { id: string } | null }) => unknown) =>
    selector({ user: { id: 'me' } }),
}));

// The tab stays mounted: a visit is a focus, not a mount.
let mockVisitTab: () => void = () => undefined;
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    useFocusEffect: (effect: () => undefined | (() => void)) => {
      mockVisitTab = effect;
      useEffect(effect, [effect]);
    },
  };
});

import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import type { LeaderboardEntry } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareSheetStore } from '@/features/share/shareSheetStore';
import { gamificationApi } from '@/services/api';
import LeaderboardScreen from '../../../../app/(main)/(tabs)/leaderboard';

const getLeaderboard = gamificationApi.getLeaderboard as jest.Mock;
const getMyProgress = gamificationApi.getMyProgress as jest.Mock;
const getMyLevel = gamificationApi.getMyLevel as jest.Mock;

function entry(
  partial: Partial<LeaderboardEntry> & Pick<LeaderboardEntry, 'userId' | 'rank'>,
): LeaderboardEntry {
  return { totalPoints: 10, currentLevel: 1, ...partial };
}

describe('LeaderboardScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useShareSheetStore.setState({ visible: false });
    getMyProgress.mockResolvedValue({
      userId: 'me',
      totalPoints: 30,
      currentLevel: 1,
      updatedAt: new Date().toISOString(),
    });
    getMyLevel.mockResolvedValue({
      userId: 'me',
      currentLevel: 1,
      totalPoints: 30,
      currentLevelMinPoints: 0,
      nextLevelMinPoints: 50,
      pointsToNextLevel: 20,
    });
  });

  it('shows an error state when the leaderboard API fails', async () => {
    getLeaderboard.mockRejectedValue(new Error('boom'));
    const { findByText } = renderWithProviders(<LeaderboardScreen />);
    expect(await findByText(/Sıralama yüklenemedi/)).toBeTruthy();
  });

  // MB-11: neither an empty board nor a lost one.
  it('says that there is no connection instead of "no rankings yet"', async () => {
    getLeaderboard.mockResolvedValue([entry({ userId: 'me', rank: 1, totalPoints: 30 })]);
    act(() => onlineManager.setOnline(false));
    try {
      const { findByText, queryByText } = renderWithProviders(<LeaderboardScreen />);
      expect(await findByText('Bağlantı yok')).toBeTruthy();
      expect(queryByText(/Henüz sıralama yok/)).toBeNull();

      act(() => onlineManager.setOnline(true));
      expect(await findByText(/İlk sıradasınız/)).toBeTruthy();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });

  it('keeps the board on screen when a later read fails', async () => {
    getLeaderboard
      .mockResolvedValueOnce([entry({ userId: 'me', rank: 1, totalPoints: 30 })])
      .mockRejectedValue(new Error('boom'));
    const { findByText, queryByText, queryClient } = renderWithProviders(<LeaderboardScreen />);
    await findByText(/İlk sıradasınız/);

    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['gamification', 'leaderboard'] });
    });

    expect(getLeaderboard).toHaveBeenCalledTimes(2);
    expect(queryByText(/Sıralama yüklenemedi/)).toBeNull();
    expect(queryByText(/İlk sıradasınız/)).toBeTruthy();
  });

  // MB-22: nothing else refreshes points and rank after a share or a check.
  it('reads the board and the points again on a visit after more than a minute, not before', async () => {
    getLeaderboard.mockResolvedValue([entry({ userId: 'me', rank: 1, totalPoints: 30 })]);
    const { findByText } = renderWithProviders(<LeaderboardScreen />);
    await findByText(/İlk sıradasınız/);
    expect(getLeaderboard).toHaveBeenCalledTimes(1);

    const start = Date.now();
    const clock = jest.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(start + 40_000);
      await act(async () => mockVisitTab());
      expect(getLeaderboard).toHaveBeenCalledTimes(1);

      clock.mockReturnValue(start + 70_000);
      await act(async () => mockVisitTab());
      expect(getLeaderboard).toHaveBeenCalledTimes(2);
      expect(getMyLevel).toHaveBeenCalledTimes(2);
      expect(getMyProgress).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('renders the empty board with how-to-earn and share CTA', async () => {
    getLeaderboard.mockResolvedValue([]);
    const { findByText } = renderWithProviders(<LeaderboardScreen />);
    expect(await findByText(/Henüz sıralama yok|Henuz/)).toBeTruthy();
    expect(await findByText(/Nasıl puan kazanılır|Nasil/)).toBeTruthy();
    fireEvent.press(await findByText('Park yeri paylaş'));
    await waitFor(() => expect(useShareSheetStore.getState().visible).toBe(true));
  });

  it('renders a solo self state for one entry', async () => {
    getLeaderboard.mockResolvedValue([entry({ userId: 'me', rank: 1, totalPoints: 30 })]);
    const { findByText } = renderWithProviders(<LeaderboardScreen />);
    expect(await findByText(/İlk sıradasın|Ilk/)).toBeTruthy();
    expect(await findByText('Listede henüz başka sürücü yok.')).toBeTruthy();
    expect(await findByText('Sizin durumunuz')).toBeTruthy();
  });

  it('names a single other driver as the first one on the board', async () => {
    getLeaderboard.mockResolvedValue([entry({ userId: 'a', rank: 1, totalPoints: 30 })]);
    const { findByText } = renderWithProviders(<LeaderboardScreen />);
    expect(await findByText('Listenin ilk sürücüsü')).toBeTruthy();
  });

  it('marks the own row when the server sends a pseudonymous id with isMe', async () => {
    const own = { ...entry({ userId: 'p-7f3a', rank: 1, totalPoints: 30 }), isMe: true };
    getLeaderboard.mockResolvedValue([own]);
    const { findByText, queryByText } = renderWithProviders(<LeaderboardScreen />);
    expect(await findByText(/İlk sıradasınız/)).toBeTruthy();
    expect(queryByText('Listenin ilk sürücüsü')).toBeNull();
  });

  it('renders podium content for three or more entries', async () => {
    getLeaderboard.mockResolvedValue([
      entry({ userId: 'a', rank: 1, totalPoints: 90 }),
      entry({ userId: 'b', rank: 2, totalPoints: 40 }),
      entry({ userId: 'me', rank: 3, totalPoints: 30 }),
      entry({ userId: 'd', rank: 4, totalPoints: 5 }),
    ]);
    const { findByText, findAllByText } = renderWithProviders(<LeaderboardScreen />);
    expect(await findByText('Sıralama')).toBeTruthy();
    expect(await findByText('Sizin durumunuz')).toBeTruthy();
    expect((await findAllByText('+5')).length).toBeGreaterThanOrEqual(2);
    expect(await findByText('+20')).toBeTruthy();
  });

  // MPROF-10: a screen reader hears each place as one sentence with its unit, not five bare stops.
  it('a row reads rank, name, level and points in one label', async () => {
    getLeaderboard.mockResolvedValue([
      entry({ userId: 'a', rank: 1, totalPoints: 90, currentLevel: 3 }),
      entry({ userId: 'b', rank: 2, totalPoints: 40, currentLevel: 2 }),
      entry({ userId: 'me', rank: 3, totalPoints: 30 }),
      entry({ userId: 'd', rank: 4, totalPoints: 5 }),
    ]);
    const { findByLabelText, getByLabelText } = renderWithProviders(<LeaderboardScreen />);

    expect(await findByLabelText('4. sıra, Sürücü D, Seviye 1, 5 puan')).toBeTruthy();
    expect(getByLabelText('1. sıra, Sürücü A, Seviye 3, 90 puan')).toBeTruthy();
    expect(getByLabelText('3. sıra, Siz, Seviye 1, 30 puan')).toBeTruthy();
    expect(getByLabelText('Sıra, #3')).toBeTruthy();
    expect(getByLabelText('Toplam, 30 puan')).toBeTruthy();
    expect(await findByLabelText('Seviye ilerlemesi')).toBeTruthy();
  });

  // RVP-13: one name for one driver, whoever looks.
  it('names a driver by the handle of the server, and by the id where an older server sends none', async () => {
    getLeaderboard.mockResolvedValue([
      { ...entry({ userId: 'p-11c0', rank: 1, totalPoints: 90 }), handle: '9BC1F0' },
      { ...entry({ userId: 'b', rank: 2, totalPoints: 40 }), handle: null },
    ]);
    const { findByLabelText, getByLabelText } = renderWithProviders(<LeaderboardScreen />);

    expect(await findByLabelText('1. sıra, Sürücü 9BC1F0, Seviye 1, 90 puan')).toBeTruthy();
    expect(getByLabelText('2. sıra, Sürücü B, Seviye 1, 40 puan')).toBeTruthy();
  });

  it('reads the own row outside the board as not ranked', async () => {
    getLeaderboard.mockResolvedValue([
      entry({ userId: 'a', rank: 1, totalPoints: 90 }),
      entry({ userId: 'b', rank: 2, totalPoints: 40 }),
    ]);
    const { findByLabelText, getByLabelText } = renderWithProviders(<LeaderboardScreen />);

    expect(await findByLabelText('Siz, sıralamada değil, Seviye 1, 30 puan')).toBeTruthy();
    expect(getByLabelText('2. sıra, Sürücü B, Seviye 1, 40 puan')).toBeTruthy();
  });
});
