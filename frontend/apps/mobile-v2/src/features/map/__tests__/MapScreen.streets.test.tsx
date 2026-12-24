import React from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import { NetworkError } from '@parkio/api-client';
import type { GeocodeResult, MunicipalFacility, RoadsideSegment } from '@parkio/types';
import { appConfig } from '@/config/env';
import { DEFAULT_MUNICIPAL_MAP_FILTERS } from '@/features/municipal/municipalFilterModel';
import { useMunicipalFilterStore } from '@/features/municipal/municipalFilterStore';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockCarParks = jest.fn();
const mockStreets = jest.fn();
const mockPush = jest.fn();
const mockSetMunicipal = jest.fn();
const mockSetFlag = jest.fn();
const mockMapProps: { current: Record<string, (value?: unknown) => void> } = { current: {} };
const HERE = { lat: 38.424, lng: 27.143 };
const mockPosition: { current: typeof HERE | null } = { current: HERE };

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
        setDestinationMarker: mockSetFlag,
        setParkedCarMarker: jest.fn(),
        setRecommendedHighlights: jest.fn(),
      }));
      return null;
    }),
  };
});
const mockSearch: {
  current: {
    onSearchArea?: () => void;
    onPickPlace?: (place: GeocodeResult) => void;
    onClearPlace?: () => void;
  };
} = { current: {} };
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
    position: mockPosition.current,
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
    getNearbyMunicipalFacilitiesWithRoadsideFlag: (...args: unknown[]) => mockCarParks(...args),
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
    expect(screen.getByText('08:00–20:00')).toBeOnTheScreen();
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

    it('asks for the streets again at a press on the notice of the whole map', async () => {
      mockCarParks.mockResolvedValue({ facilities: [], roadsidePublished: true });
      mockStreets.mockRejectedValueOnce(new NetworkError());
      renderWithProviders(<MapScreen />);
      await expectOffline();
      fireEvent.press(screen.getByRole('button', { name: tr['map.state.retry'] }));
      expect(await screen.findByText('1 belediye otoparkı')).toBeOnTheScreen();
    });
  });

  it('says that they could not be read, not that none are near, and asks again at a press', async () => {
    mockCarParks.mockResolvedValue({ facilities: [], roadsidePublished: true });
    mockStreets.mockRejectedValue(new Error('unreachable'));
    const { queryClient } = renderWithProviders(<MapScreen />);
    expect(await screen.findByText(tr['map.municipal.summary.error'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['map.municipal.summary.noneNearby'])).toBeNull();

    // Every half minute the map asks by itself: its sentence does not go and come back with that.
    let refuse: (error: Error) => void = () => undefined;
    mockStreets.mockReturnValueOnce(new Promise((_resolve, reject) => (refuse = reject)));
    act(() => void queryClient.refetchQueries({ predicate: ({ state }) => state.status === 'error' }));
    await waitFor(() => expect(mockStreets).toHaveBeenCalledTimes(2));
    expect(screen.getByText(tr['map.municipal.summary.error'])).toBeOnTheScreen();
    await act(async () => refuse(new Error('unreachable')));

    mockStreets.mockResolvedValue([street]);
    fireEvent.press(screen.getByRole('button', { name: tr['map.municipal.summary.retryA11y'] }));
    expect(await screen.findByText('1 belediye otoparkı')).toBeOnTheScreen();
  });

  it('looks for them again in another area, after one with none', async () => {
    mockCarParks.mockResolvedValue({ facilities: [], roadsidePublished: true });
    mockStreets.mockResolvedValueOnce([]).mockReturnValue(new Promise(() => undefined));
    renderWithProviders(<MapScreen />);
    expect(await screen.findByText(tr['map.municipal.summary.noneNearby'])).toBeOnTheScreen();
    act(() => mockMapProps.current.onMoveEnd?.({ lat: 38.6, lng: 27.4, zoom: 14, byGesture: true }));
    act(() => mockSearch.current.onSearchArea?.());
    await waitFor(() => expect(mockStreets).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(tr['map.municipal.summary.loading'])).toBeOnTheScreen();
  });

  it('counts only car parks against their limit', async () => {
    const many = Array.from({ length: 99 }, (_, index) => ({ ...carPark, id: `car-park-${index}` }));
    mockCarParks.mockResolvedValue({ facilities: many, roadsidePublished: true });
    renderWithProviders(<MapScreen />);
    await waitFor(() => expect(pins()).toHaveLength(100));
    expect(screen.getByText('100 belediye otoparkı')).toBeOnTheScreen();
  });
});

/** The map went there, but the card stayed closed and the flag lay over the pin. */
describe('MapScreen and a car park that somebody searches by its name', () => {
  const found: GeocodeResult = {
    id: 'found-1',
    displayName: 'Synthetic car park, Konak, İzmir',
    primary: 'Katlı otopark',
    secondary: 'Konak, İzmir',
    kind: 'CAR_PARK',
    facilityId: carPark.id,
    lat: 38.5,
    lng: 27.2,
  };
  const FLAG = { lat: 38.5, lng: 27.2, label: 'Katlı otopark' };
  const pick = () => act(() => mockSearch.current.onPickPlace?.(found));
  const flag = () => mockSetFlag.mock.lastCall?.[0];
  const card = () => screen.queryByText('Synthetic car park');
  /** What the server knows around the place that is searched. */
  let there: MunicipalFacility[];

  beforeEach(() => {
    jest.clearAllMocks();
    useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
    there = [carPark];
    mockCarParks.mockImplementation(async ({ lat }: { lat: number }) => ({
      facilities: lat === found.lat ? there : [],
      roadsidePublished: false,
    }));
  });
  afterEach(() => {
    mockPosition.current = HERE;
    act(() => useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS }));
  });

  it('opens its card, and puts no flag over its pin', async () => {
    renderWithProviders(<MapScreen />);
    expect(await screen.findByText(tr['map.municipal.summary.noneNearby'])).toBeOnTheScreen();
    pick();
    expect(flag()).toEqual(FLAG);
    await waitFor(() => expect(card()).toBeOnTheScreen());
    expect(pins()).toEqual([carPark.id]);
    expect(flag()).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('opens it also where the filters hide its pin, and marks the place', async () => {
    useMunicipalFilterStore.setState({ occupancy: 'live' });
    renderWithProviders(<MapScreen />);
    pick();
    await waitFor(() => expect(card()).toBeOnTheScreen());
    expect(pins()).toEqual([]);
    expect(flag()).toEqual(FLAG);
  });

  it('closes the card of one that was chosen by its pin when a filter hides that pin', async () => {
    mockCarParks.mockResolvedValue({ facilities: [carPark], roadsidePublished: false });
    renderWithProviders(<MapScreen />);
    await waitFor(() => expect(pins()).toEqual([carPark.id]));
    tapPin(carPark.id);
    expect(card()).toBeOnTheScreen();
    act(() => useMunicipalFilterStore.setState({ occupancy: 'live' }));
    expect(card()).toBeNull();
  });

  it('opens its page where the map shows no car parks, and no card when it shows them again', async () => {
    useMunicipalFilterStore.setState({ layerEnabled: false });
    renderWithProviders(<MapScreen />);
    pick();
    expect(mockPush.mock.calls).toEqual([
      [{ pathname: '/(main)/facilities/[id]', params: { id: carPark.id } }],
    ]);
    act(() => useMunicipalFilterStore.setState({ layerEnabled: true }));
    await waitFor(() => expect(pins()).toEqual([carPark.id]));
    expect(card()).toBeNull();
  });

  it('only marks the place where the app shows no car parks at all', () => {
    const feature = jest.replaceProperty(appConfig.features, 'municipalDiscovery', false);
    try {
      renderWithProviders(<MapScreen />);
      pick();
      expect(flag()).toEqual(FLAG);
      expect(mockPush).not.toHaveBeenCalled();
    } finally {
      feature.restore();
    }
  });

  it('marks the place where the car park is gone, and opens nothing when it is back', async () => {
    there = [];
    renderWithProviders(<MapScreen />);
    pick();
    expect(await screen.findByText(tr['map.municipal.summary.noneNearby'])).toBeOnTheScreen();
    expect(flag()).toEqual(FLAG);
    there = [carPark];
    act(() => mockMapProps.current.onMoveEnd?.({ lat: 38.5, lng: 27.23, zoom: 14, byGesture: true }));
    act(() => mockSearch.current.onSearchArea?.());
    await waitFor(() => expect(pins()).toEqual([carPark.id]));
    expect(card()).toBeNull();
  });

  // Without a position the map has nowhere to go back to: the search stays around the place.
  describe('that is cleared while the position is not known', () => {
    const clear = () => act(() => mockSearch.current.onClearPlace?.());
    beforeEach(() => {
      mockPosition.current = null;
    });

    it('does not open its card when the answer comes', async () => {
      renderWithProviders(<MapScreen />);
      pick();
      expect(flag()).toEqual(FLAG);
      clear();
      expect(flag()).toBeNull();
      await waitFor(() => expect(pins()).toEqual([carPark.id]));
      expect(card()).toBeNull();
    });

    it('leaves the card of another one open', async () => {
      there = [carPark, { ...carPark, id: 'other', displayName: 'Another car park' }];
      renderWithProviders(<MapScreen />);
      pick();
      await waitFor(() => expect(card()).toBeOnTheScreen());
      tapPin('other');
      clear();
      expect(screen.getByText('Another car park')).toBeOnTheScreen();
    });
  });
});
