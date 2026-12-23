import type { PublicSpot } from '@parkio/types';
import { act, screen } from '@testing-library/react-native';
import { SpotSheet } from '@/features/map/SpotSheet';
import { recordServerDate, resetServerClock } from '@/services/serverClock';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SpotCard } from '../SpotCard';

jest.mock('@/features/spots/useSpotPhoto', () => ({
  useSpotPhoto: () => ({ data: undefined, isError: false, refetch: jest.fn() }),
}));
jest.mock('@/features/spots/SpotActions', () => {
  const { Text } = jest.requireActual('react-native');
  return { SpotActions: () => <Text>mock-actions</Text> };
});
jest.mock('@gorhom/bottom-sheet', () => {
  const ReactNative = jest.requireActual('react-native');
  const ReactLocal = jest.requireActual('react');
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(({ children }: { children: React.ReactNode }, _ref: unknown) => (
      <ReactNative.View>{children}</ReactNative.View>
    )),
    BottomSheetScrollView: ({ children }: { children: React.ReactNode }) => (
      <ReactNative.ScrollView>{children}</ReactNative.ScrollView>
    ),
  };
});

const NOW = Date.parse('2026-12-10T10:00:00Z');
const MINUTE = 60_000;

const spot = {
  id: '0b8f6c3a-0000-4000-8000-000000000010',
  mediaId: '0b8f6c3a-0000-4000-8000-000000000011',
  latitude: 38.424,
  longitude: 27.143,
  addressText: 'Örnek Sokak',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  createdAt: new Date(NOW - 5 * MINUTE).toISOString(),
  expiresAt: new Date(NOW + 10 * MINUTE).toISOString(),
  updatedAt: new Date(NOW - MINUTE).toISOString(),
} as PublicSpot;

/** MM-14: the time of a spot is the server's, and it can run out between two answers. */
describe.each([
  ['the sheet on the map', () => <SpotSheet spot={spot} distanceMeters={80} onClose={jest.fn()} onOpenDetail={jest.fn()} closeOnBack={false} />],
  ['a card', () => <SpotCard spot={spot} photoUri={null} />],
])('%s of a spot whose time runs out', (name, ui) => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    resetServerClock();
  });

  it('says that it has ended and offers no claim', () => {
    jest.setSystemTime(NOW);
    renderWithProviders(ui());
    expect(screen.getByText(/Aktif/)).toBeOnTheScreen();
    act(() => {
      jest.advanceTimersByTime(11 * MINUTE);
    });
    expect(screen.getByText(/Süresi doldu/)).toBeOnTheScreen();
    expect(screen.queryByText(/Aktif/)).toBeNull();
    expect(screen.queryByText('00:00')).toBeNull();
    if (name.startsWith('the sheet')) expect(screen.queryByText('mock-actions')).toBeNull();
  });

  it('is open while the server says so, although the phone is a quarter of an hour ahead', () => {
    jest.setSystemTime(NOW + 15 * MINUTE);
    recordServerDate(new Date(NOW).toUTCString());
    renderWithProviders(ui());
    expect(screen.getByText(/Aktif/)).toBeOnTheScreen();
    expect(screen.getByText('10:00')).toBeOnTheScreen();
  });
});
