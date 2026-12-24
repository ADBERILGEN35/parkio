import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import * as Linking from 'expo-linking';
import { Platform, Share } from 'react-native';
import { ToastProvider } from '@/providers/ToastProvider';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import ParkingHistoryScreen from '../../../../app/(main)/profile/parking-history';

const mockTrack = jest.fn();
const mockSession = {
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'COMPLETED' as const,
  parkingSource: 'MANUAL' as const,
  startedAt: '2026-07-21T09:00:00Z',
  endedAt: '2026-07-21T10:00:00Z',
  latitude: 41.0082,
  longitude: 28.9784,
  estimatedFee: null,
  lastConfirmedAt: '2026-07-21T09:00:00Z',
  completionType: 'MANUAL' as const,
};

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
}));
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));
jest.mock('@/services/api', () => ({
  parkingApi: {
    getParkingSessionHistory: async () => ({ items: [mockSession], nextCursor: null }),
    getActiveParkingSession: async () => null,
  },
}));
jest.mock('@/services/productAnalytics', () => ({
  ...jest.requireActual('@/services/productAnalytics'),
  trackProductEvent: (...args: unknown[]) => mockTrack(...args),
}));

const openURL = Linking.openURL as jest.Mock;

/** MB-27: the history said when and how long, never where; the web opens the place and shares it. */
describe('where a past parking was', () => {
  let share: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'user@example.test', displayName: 'A', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
    openURL.mockResolvedValue(true);
    share = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
  });

  afterEach(() => jest.restoreAllMocks());

  async function press(name: RegExp) {
    renderWithProviders(
      <ToastProvider>
        <ParkingHistoryScreen />
      </ToastProvider>,
    );
    const button = await screen.findByRole('button', { name });
    await act(async () => {
      fireEvent.press(button);
      fireEvent.press(button);
    });
  }

  it.each([
    ['android', /^geo:41\.0082,28\.9784\?q=41\.0082,28\.9784\(/],
    ['ios', /^maps:\/\/\?ll=41\.0082,28\.9784&q=/],
  ] as const)('opens the place once in the maps app of %s', async (os, url) => {
    jest.replaceProperty(Platform, 'OS', os);
    await press(/^Haritada aç, .*21/);
    expect(openURL.mock.calls).toEqual([[expect.stringMatching(url)]]);
  });

  it('opens the link in the browser without a maps app, and says when that fails too', async () => {
    openURL.mockRejectedValue(new Error('no activity'));
    await press(/^Haritada aç/);
    expect(openURL).toHaveBeenCalledTimes(2);
    expect(openURL.mock.calls[1][0]).toMatch(/^https:\/\/www\.openstreetmap\.org\/.*41\.0082/);
    expect(await screen.findByText('Harita açılamadı. Tekrar deneyin.')).toBeOnTheScreen();
  });

  it('opens one share sheet with the link', async () => {
    await press(/^Paylaş, .*21/);
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0][0].message).toMatch(/^Park konumum:\nhttps:\/\/www\.openstreetmap\.org\//);
  });

  it('writes the position neither on the screen nor into an event', async () => {
    await press(/^Haritada aç/);
    await press(/^Paylaş/);
    expect(screen.queryByText(/41[.,]00|28[.,]97/)).toBeNull();
    expect(mockTrack).not.toHaveBeenCalled();
  });
});
