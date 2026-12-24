import { fireEvent, waitFor } from '@testing-library/react-native';
import * as Linking from 'expo-linking';
import type { PublicSpot } from '@parkio/types';
import { tr } from '@/i18n/translations';
import { trackNavigationStarted } from '@/services/spaTelemetry';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockSpotId = '0b8f6c3a-0000-4000-8000-000000000001';
const mockSpot = jest.fn<PublicSpot | undefined, []>();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: mockSpotId }),
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));
jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => undefined) }));
jest.mock('@/services/spaTelemetry', () => ({ trackNavigationStarted: jest.fn() }));
jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual('@tanstack/react-query');
  return {
    ...actual,
    useQuery: (options: { queryKey: readonly unknown[] }) => {
      const key = options.queryKey.join('/');
      if (key.includes('/media-access-url')) return { data: undefined };
      if (key.endsWith('/own')) return { data: undefined, refetch: jest.fn() };
      if (key.endsWith('/vehicle')) return { data: undefined };
      if (key.includes('my-spots')) {
        return { data: [], refetch: jest.fn(), isPending: false, fetchStatus: 'idle' };
      }
      if (key.includes('sessions/active')) return { data: null, isPending: false };
      return { data: mockSpot(), isError: false, error: null, isPending: false, fetchStatus: 'idle', refetch: jest.fn() };
    },
  };
});
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/spots/SpotActions', () => ({ SpotActions: () => null }));
jest.mock('@/features/parking/ActiveParkingSessionBanner', () => ({ ActiveParkingSessionBanner: () => null }));

import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

function spot(overrides: Partial<PublicSpot> = {}): PublicSpot {
  const now = Date.now();
  return {
    id: mockSpotId,
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: 'Örnek sokak',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'VERIFIED',
    viewerOwnsSpot: false,
    createdAt: new Date(now - 5 * 60_000).toISOString(),
    expiresAt: new Date(now + 40 * 60_000).toISOString(),
    updatedAt: new Date(now - 60_000).toISOString(),
    ...overrides,
  };
}

/** PG-1: the page of a free place had a map that does not react, and no way to a map app. */
describe('SpotDetailScreen directions', () => {
  beforeEach(() => jest.clearAllMocks());

  it('opens directions to a live spot of another driver', async () => {
    mockSpot.mockReturnValue(spot());
    const view = renderWithProviders(<SpotDetailScreen />);
    fireEvent.press(view.getByRole('button', { name: tr['spot.directions'] }));
    await waitFor(() =>
      expect((Linking.openURL as jest.Mock).mock.calls).toEqual([
        ['https://www.google.com/maps/dir/?api=1&destination=38.43%2C27.14'],
      ]),
    );
    expect((trackNavigationStarted as jest.Mock).mock.calls).toEqual([['COMMUNITY_SPOT']]);
  });

  it.each<[string, Partial<PublicSpot>]>([
    ['the own spot', { viewerOwnsSpot: true }],
    ['a taken spot', { status: 'FILLED' }],
    ['the spot the viewer claimed', { status: 'FILLED', parkingSessionId: '0b8f6c3a-0000-4000-8000-0000000000c1' }],
    ['an expired spot', { status: 'EXPIRED' }],
    ['a reported spot that left the map', { status: 'SUSPICIOUS', communityWarning: null }],
  ])('does not offer it for %s', (_reason, change) => {
    mockSpot.mockReturnValue(spot(change));
    const view = renderWithProviders(<SpotDetailScreen />);
    expect(view.queryByRole('button', { name: tr['spot.directions'] })).toBeNull();
  });
});
