import { act, fireEvent, screen } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import type { LocationState } from '@/features/map/hooks';
import { parkingKeys } from '@/data/keys';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { ActiveParkingSessionBanner } from '../ActiveParkingSessionBanner';
import { ParkHereStartControl } from '../ParkHereStartControl';

jest.mock('@/services/api', () => ({
  parkingApi: {
    getActiveParkingSession: jest.fn(async () => null),
    getParkingSessionLifecycleConfig: jest.fn(),
    startParkingSession: jest.fn(),
    completeParkingSession: jest.fn(),
    cancelParkingSession: jest.fn(),
  },
}));

jest.mock('@/hooks/useOnlineStatus', () => ({
  useOnlineStatus: jest.fn(() => false),
}));

// The map of the pin picker needs the native web view.
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));

jest.mock('expo-location', () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5, BestForNavigation: 6 },
  getLastKnownPositionAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
}));

const location: LocationState = {
  status: 'granted',
  canAskAgain: true,
  getCanAskAgain: () => true,
  position: { lat: 41.0082, lng: 28.9784 },
  accuracy: 10,
  getAccuracy: () => 10,
  requestPermission: jest.fn(async () => true),
  request: jest.fn(async () => ({ lat: 41.0082, lng: 28.9784 })),
  refresh: jest.fn(async () => ({ lat: 41.0082, lng: 28.9784 })),
};

/** The app was started without a connection: the active-session query waits, paused. */
describe('parking session controls after an offline start', () => {
  beforeEach(() => {
    act(() => onlineManager.setOnline(false));
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'user@example.test', displayName: 'A', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
  });
  afterEach(() => act(() => onlineManager.setOnline(true)));

  it('says the session card is offline instead of loading forever', async () => {
    renderWithProviders(<ActiveParkingSessionBanner />);
    expect(await screen.findByText('Çevrimdışısınız. Bağlantınız gelince tekrar deneyin.')).toBeTruthy();
    expect(screen.queryByLabelText('Aktif park oturumu yükleniyor…')).toBeNull();
  });

  it('still shows the start control', async () => {
    renderWithProviders(<ParkHereStartControl location={location} />);
    expect(await screen.findByTestId('park-here-start')).toBeTruthy();
  });
  it('says nothing was sent when the driver leaves while offline', async () => {
    const view = renderWithProviders(<ActiveParkingSessionBanner />);
    act(() =>
      view.queryClient.setQueryData(parkingKeys.activeSession(), {
        id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
        status: 'ACTIVE',
        parkingSource: 'MANUAL',
        startedAt: '2026-12-09T09:00:00Z',
        endedAt: null,
        latitude: 41.0082,
        longitude: 28.9784,
        estimatedFee: null,
        lastConfirmedAt: '2026-12-09T09:00:00Z',
        completionType: null,
      }),
    );
    fireEvent.press(await screen.findByText('Ayrıldım'));
    fireEvent.press(screen.getByText('Evet, ayrıldım'));
    expect(
      await screen.findByText('İnternet bağlantınız yok, istek gönderilmedi. Bağlanınca tekrar deneyin.'),
    ).toBeTruthy();
  });
});
