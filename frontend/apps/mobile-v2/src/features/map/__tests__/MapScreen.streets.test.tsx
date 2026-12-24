import React from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import type { MunicipalFacility, RoadsideSegment } from '@parkio/types';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockCarParks = jest.fn();
const mockStreets = jest.fn();
const mockPush = jest.fn();
const mockSetMunicipal = jest.fn();
const mockMapProps: { current: Record<string, (value?: unknown) => void> } = { current: {} };

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: true, smartParkingAssistant: false },
  },
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  useNavigation: () => ({ setParams: jest.fn() }),
  useFocusEffect: jest.fn(),
}));
jest.mock('@gorhom/bottom-sheet', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactNative = require('react-native');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLocal = require('react');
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
jest.mock('@/features/map/MapSurface', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLocal = require('react');
  return {
    MapSurface: ReactLocal.forwardRef((props: typeof mockMapProps.current, ref: React.Ref<unknown>) => {
      mockMapProps.current = props;
      ReactLocal.useImperativeHandle(ref, () => ({
        flyTo: jest.fn(),
        jumpTo: jest.fn(),
        retry: jest.fn(),
        setUserLocation: jest.fn(),
        setSpots: jest.fn(),
        setSelected: jest.fn(),
        setMunicipalFacilities: mockSetMunicipal,
        setSelectedMunicipal: jest.fn(),
        setDestinationMarker: jest.fn(),
        setParkedCarMarker: jest.fn(),
        setRecommendedHighlights: jest.fn(),
      }));
      return null;
    }),
  };
});
const mockSearch: { current: { onSearchArea?: () => void } } = { current: {} };
jest.mock('@/features/map/MapSearchOverlay', () => ({
  MapSearchOverlay: (props: typeof mockSearch.current) => {
    mockSearch.current = props;
    return null;
  },
}));
jest.mock('@/features/map/SpotSheet', () => ({ SpotSheet: () => null }));
jest.mock('@/features/map/hooks', () => ({
  ...jest.requireActual('@/features/map/hooks'),
  useLocation: () => ({
    status: 'granted',
    canAskAgain: true,
    position: { lat: 38.424, lng: 27.143 },
    accuracy: 12,
    error: null,
    request: jest.fn(),
    refresh: jest.fn(),
  }),
  useAccessPolicy: () => ({ data: null }),
  useNearbySpots: () => ({
    data: [],
    isSuccess: true,
    isError: false,
    isFetching: false,
    isPlaceholderData: false,
    fetchStatus: 'idle',
    error: null,
    refetch: jest.fn(),
    dataUpdatedAt: Date.now(),
  }),
}));
jest.mock('@/features/smart-return/useSmartReturn', () => ({
  useSmartReturn: () => ({ data: null }),
  useSmartReturnMutations: () => ({
    leftByCar: { isPending: false, mutateAsync: jest.fn() },
    notByCar: { isPending: false, mutateAsync: jest.fn() },
  }),
  todayAt: jest.fn(),
  todayKey: () => '2026-12-24',
}));
jest.mock('@/features/smart-return/MorningPromptModal', () => ({ MorningPromptModal: () => null }));
jest.mock('@/features/parking/ActiveParkingSessionBanner', () => ({ ActiveParkingSessionBanner: () => null }));
jest.mock('@/features/parking/ParkHereStartControl', () => ({ ParkHereStartControl: () => null }));
jest.mock('@/features/parking/useActiveParkingSession', () => ({
  useActiveParkingSession: () => ({ data: null, isPending: false }),
}));
jest.mock('@/services/api', () => ({
  parkingApi: {
    getNearbyMunicipalFacilities: async () => (await mockCarParks()).facilities,
    getNearbyMunicipalFacilitiesWithRoadsideFlag: () => mockCarParks(),
    getNearbyRoadsideSegments: (...args: unknown[]) => mockStreets(...args),
  },
}));

import MapScreen from '../../../../app/(main)/(tabs)/map';

const carPark: MunicipalFacility = {
  id: 'car-park',
  displayName: 'Synthetic car park',
  operatorName: null,
  facilityType: 'OFF_STREET',
  addressText: null,
  latitude: 38.425,
  longitude: 27.144,
  capacityTotal: 80,
  availableSpaces: null,
  occupiedSpaces: null,
  freshness: 'UNAVAILABLE',
  attribution: null,
  sourceLabel: 'Synthetic',
  lastUpdatedAt: null,
  contributingSourceKeys: null,
  selectedFieldProvenanceSummary: null,
  registryConfidenceOrReviewStatus: null,
  availabilitySource: null,
  availabilityFreshness: 'UNAVAILABLE',
  availabilityObservationTimestamp: null,
};
/** As a server before `sourceListDate` sends it: that server has no page for a street. */
const olderStreet: RoadsideSegment = {
  id: 'street',
  displayName: 'Synthetic street 7',
  district: 'KONAK',
  neighborhood: 'ALSANCAK',
  address: null,
  latitude: 38.4245,
  longitude: 27.1435,
  capacityTotal: 24,
  availableSpaces: null,
  sourceAgeClassification: null,
  attribution: null,
  legalStatusUnknown: true,
  updatedAt: '2026-12-01T03:00:00Z',
};
const street: RoadsideSegment = {
  ...olderStreet,
  updatedAt: null,
  sourceListDate: '2022-11-25',
  openingHours: { opens: '08:00', closes: '20:00' },
  openAroundTheClock: false,
};

const pins = () =>
  (mockSetMunicipal.mock.lastCall?.[0] ?? []).map((pin: { id: string }) => pin.id) as string[];
const button = (name: string) => screen.queryByRole('button', { name });
const tapPin = (id: string) => act(() => mockMapProps.current.onMunicipalTap?.(id));

/** PG-23: the street car parks of Explore were gone after signing in, and their page was "not found". */
describe('MapScreen and the street car parks', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCarParks.mockResolvedValue({ facilities: [carPark], roadsidePublished: true });
    mockStreets.mockResolvedValue([street]);
  });

  it('shows them beside the car parks, and leads to the page of one', async () => {
    renderWithProviders(<MapScreen />);
    await waitFor(() => expect(pins()).toEqual([carPark.id, street.id]));
    expect(mockStreets).toHaveBeenCalledTimes(1);
    expect(mockStreets).toHaveBeenCalledWith(
      { lat: 38.424, lng: 27.143, radiusMeters: 1500, limit: 50 },
      expect.anything(),
    );

    tapPin(street.id);
    expect(screen.getByText('Synthetic street 7')).toBeOnTheScreen();
    expect(screen.getByText('ALSANCAK, KONAK')).toBeOnTheScreen();
    expect(screen.getByText('24 kapasite')).toBeOnTheScreen();
    expect(screen.getByText('Her gün 08:00–20:00')).toBeOnTheScreen();
    expect(screen.getByText('Belediye listesi, Kasım 2022')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: tr['map.municipal.openDetail'] }));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/(main)/facilities/[id]',
      params: expect.objectContaining({ id: street.id }),
    });
  });

  it.each([false, null])('asks for none when the server says %s about them', async (roadsidePublished) => {
    mockCarParks.mockResolvedValue({ facilities: [carPark], roadsidePublished });
    renderWithProviders(<MapScreen />);
    await waitFor(() => expect(pins()).toEqual([carPark.id]));
    expect(mockStreets).not.toHaveBeenCalled();
  });

  it('offers directions, and no details, where an older server has no page for them', async () => {
    mockStreets.mockResolvedValue([olderStreet]);
    renderWithProviders(<MapScreen />);
    await waitFor(() => expect(pins()).toContain(olderStreet.id));
    tapPin(olderStreet.id);
    expect(button(tr['map.municipal.openInMaps'])).toBeOnTheScreen();
    expect(button(tr['map.municipal.openDetail'])).toBeNull();

    // The list that stands in for a map that failed opens the pages directly: here the card.
    act(() => mockMapProps.current.onMapTap?.());
    act(() => mockMapProps.current.onError?.('MAP_LOAD_FAILED'));
    fireEvent.press(screen.getByRole('button', { name: /^Synthetic street 7/ }));
    expect(button(tr['map.municipal.openInMaps'])).toBeOnTheScreen();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('says that nothing is near only once they have answered too', async () => {
    let answer: (streets: RoadsideSegment[]) => void = () => undefined;
    mockCarParks.mockResolvedValue({ facilities: [], roadsidePublished: true });
    mockStreets.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderWithProviders(<MapScreen />);
    await waitFor(() => expect(mockStreets).toHaveBeenCalled());
    expect(screen.getByText(tr['map.municipal.summary.loading'])).toBeOnTheScreen();
    // Chosen before the answer, as a saved street is.
    tapPin(street.id);

    await act(async () => answer([street]));
    expect(await screen.findByText('Synthetic street 7')).toBeOnTheScreen();
    act(() => mockMapProps.current.onMapTap?.());
    expect(screen.getByText('1 belediye otoparkı')).toBeOnTheScreen();
  });

  describe('without a connection', () => {
    afterEach(() => act(() => onlineManager.setOnline(true)));

    async function expectOffline() {
      expect(await screen.findByText(tr['map.state.offline'])).toBeOnTheScreen();
      expect(screen.queryByText(tr['map.municipal.summary.loading'])).toBeNull();
    }

    it('says so when another area is searched after one with none', async () => {
      mockCarParks.mockResolvedValue({ facilities: [], roadsidePublished: true });
      mockStreets.mockResolvedValue([]);
      renderWithProviders(<MapScreen />);
      expect(await screen.findByText(tr['map.municipal.summary.noneNearby'])).toBeOnTheScreen();
      act(() => onlineManager.setOnline(false));
      act(() => mockMapProps.current.onMoveEnd?.({ lat: 38.6, lng: 27.4, zoom: 14, byGesture: true }));
      act(() => mockSearch.current.onSearchArea?.());
      await expectOffline();
    });

    it('says so when it is lost before the streets are asked for', async () => {
      let answer: (carParks: unknown) => void = () => undefined;
      mockCarParks.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      renderWithProviders(<MapScreen />);
      await waitFor(() => expect(mockCarParks).toHaveBeenCalled());
      act(() => onlineManager.setOnline(false));
      await act(async () => answer({ facilities: [], roadsidePublished: true }));
      await expectOffline();
      expect(mockStreets).not.toHaveBeenCalled();
    });
  });

  it('does not wait for them for ever', async () => {
    mockCarParks.mockResolvedValue({ facilities: [], roadsidePublished: true });
    mockStreets.mockRejectedValue(new Error('unreachable'));
    renderWithProviders(<MapScreen />);
    expect(await screen.findByText(tr['map.municipal.summary.noneNearby'])).toBeOnTheScreen();
  });

  it('counts only car parks against their limit', async () => {
    const many = Array.from({ length: 99 }, (_, index) => ({ ...carPark, id: `car-park-${index}` }));
    mockCarParks.mockResolvedValue({ facilities: many, roadsidePublished: true });
    renderWithProviders(<MapScreen />);
    await waitFor(() => expect(pins()).toHaveLength(100));
    expect(screen.getByText('100 belediye otoparkı')).toBeOnTheScreen();
  });
});
