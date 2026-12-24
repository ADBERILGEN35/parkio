import type { ReactNode } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { parkingKeys } from '@/data/keys';
import * as api from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import TabsLayout from '../../../../app/(main)/(tabs)/_layout';

const mockTabs = ['map', 'my-spots', 'leaderboard', 'profile'];
const mockOpen = { tab: 'my-spots' };
const mockNavigate = jest.fn();

jest.mock('expo-router', () => {
  /** The navigator as far as this test needs it: the tab bar of the tab that is open. */
  function Tabs({ tabBar }: { tabBar: (props: unknown) => ReactNode }) {
    return tabBar({
      state: {
        index: mockTabs.indexOf(mockOpen.tab),
        routes: mockTabs.map((name) => ({ key: name, name })),
      },
      navigation: { emit: () => ({ defaultPrevented: false }), navigate: jest.fn() },
    });
  }
  Tabs.Screen = function TabScreen() {
    return null;
  };
  return {
    Tabs,
    usePathname: () => `/${mockOpen.tab}`,
    useRouter: () => ({ push: jest.fn(), navigate: mockNavigate }),
  };
});
jest.mock('@/services/api', () => ({ parkingApi: { getActiveParkingSession: jest.fn() } }));
jest.mock('@/components/navigation/AppTabBar', () => ({ AppTabBar: () => null }));
jest.mock('@/features/share/ShareSourceSheet', () => ({ ShareSourceSheet: () => null }));

const getActiveParkingSession = api.parkingApi.getActiveParkingSession as jest.Mock;

const running = (minutesAgo: number) => ({
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'ACTIVE' as const,
  parkingSource: 'MANUAL' as const,
  startedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  endedAt: null,
  latitude: 38.4237,
  longitude: 27.1428,
  estimatedFee: null,
  lastConfirmedAt: null,
  completionType: null,
});

const bar = () => screen.findByRole('button', { name: /^Aktif park oturumu, geçen süre 1:05:\d\d/ });

/** The answer has reached the bar: the query library tells React in a timer it sets with the answer. */
async function answered({ queryClient }: ReturnType<typeof renderWithProviders>) {
  await waitFor(() => expect(queryClient.getQueryData(parkingKeys.activeSession())).toBeDefined());
  await act(async () => new Promise((done) => setTimeout(done, 0)));
}

describe('the running record on the other tabs (D-P18)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOpen.tab = 'my-spots';
    getActiveParkingSession.mockResolvedValue(running(65));
  });

  it.each(['my-spots', 'leaderboard', 'profile'])('is on the tab "%s", and leads to the car', async (tab) => {
    mockOpen.tab = tab;
    renderWithProviders(<TabsLayout />);

    expect(await bar()).toHaveTextContent(/^car-outlineAktif park · 1:05:\d\dHaritada göster$/);
    fireEvent.press(await bar());
    expect(mockNavigate).toHaveBeenCalledWith({
      pathname: '/(main)/(tabs)/map',
      params: { parkedCar: '1' },
    });
  });

  it('is left to the card of the map on the map tab, and asks the server nothing when the tab changes', async () => {
    mockOpen.tab = 'map';
    const view = renderWithProviders(<TabsLayout />);
    await answered(view);
    expect(screen.queryByTestId('parked-car-bar')).not.toBeOnTheScreen();

    mockOpen.tab = 'profile';
    view.rerender(<TabsLayout />);
    expect(await bar()).toBeOnTheScreen();
    expect(getActiveParkingSession).toHaveBeenCalledTimes(1);
  });

  it('is not there without a running record, and goes when the record ends', async () => {
    getActiveParkingSession.mockResolvedValue(null);
    const view = renderWithProviders(<TabsLayout />);
    await answered(view);
    expect(screen.queryByTestId('parked-car-bar')).not.toBeOnTheScreen();

    act(() => view.queryClient.setQueryData(parkingKeys.activeSession(), running(65)));
    expect(await bar()).toBeOnTheScreen();
    act(() => view.queryClient.setQueryData(parkingKeys.activeSession(), null));
    await waitFor(() => expect(screen.queryByTestId('parked-car-bar')).not.toBeOnTheScreen());
  });
});
