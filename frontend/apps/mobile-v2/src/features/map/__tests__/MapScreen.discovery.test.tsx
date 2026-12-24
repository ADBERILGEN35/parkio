import { NetworkError, RateLimitError, ServerError } from '@parkio/api-client';
import { DEFAULT_MAP_CENTER } from '@parkio/geo';
import type { MunicipalFacility, PublicSpot } from '@parkio/types';
import React from 'react';
import { AccessibilityInfo, BackHandler, StyleSheet } from 'react-native';
import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';

const mockMunicipalDiscovery = jest.fn(() => true);
const mockNearbyMunicipal = jest.fn();
const mockNearbySpots = jest.fn();
const mockLocation = jest.fn();
const mockPolicy = jest.fn();
const mockPush = jest.fn();
const mockSetMunicipalFacilities = jest.fn();
const mockSetSelected = jest.fn();
const mockSetSelectedMunicipal = jest.fn();
const mockFlyTo = jest.fn();
const mockJumpTo = jest.fn();
const mockRetryMap = jest.fn();
const mockMapSurfaceProps: { current: Record<string, unknown> } = { current: {} };

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    get features() {
      return {
        smartReturn: true,
        municipalDiscovery: mockMunicipalDiscovery(),
        smartParkingAssistant: false,
      };
    },
  },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  // The map reads the return-notification param (#780).
  useLocalSearchParams: () => ({}),
  useNavigation: () => ({ setParams: jest.fn() }),
  useFocusEffect: jest.fn(),
}));

jest.mock('expo-linking', () => ({
  openSettings: jest.fn(async () => undefined),
  canOpenURL: jest.fn(async () => true),
  openURL: jest.fn(async () => undefined),
}));

jest.mock('@gorhom/bottom-sheet', () => {
  const ReactLocal = require('react');
  const ReactNative = require('react-native');
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(({ children }: { children: React.ReactNode }, _ref: unknown) => (
      <ReactNative.View testID="bottom-sheet">{children}</ReactNative.View>
    )),
    BottomSheetView: ({ children }: { children: React.ReactNode }) => (
      <ReactNative.View>{children}</ReactNative.View>
    ),
    BottomSheetScrollView: ({ children }: { children: React.ReactNode }) => (
      <ReactNative.View>{children}</ReactNative.View>
    ),
    BottomSheetFlatList: ({
      data,
      renderItem,
    }: {
      data: unknown[];
      renderItem: (info: { item: unknown; index: number }) => React.ReactNode;
    }) => (
      <ReactNative.View>
        {(data ?? []).map((item, index) => (
          <ReactNative.View key={String(index)}>{renderItem({ item, index })}</ReactNative.View>
        ))}
      </ReactNative.View>
    ),
  };
});

jest.mock('@/features/map/MapSurface', () => {
  const ReactLocal = require('react');
  const ReactNative = require('react-native');
  return {
    MapSurface: ReactLocal.forwardRef((props: Record<string, unknown>, ref: React.Ref<unknown>) => {
      mockMapSurfaceProps.current = props;
      ReactLocal.useImperativeHandle(ref, () => ({
        flyTo: mockFlyTo,
        jumpTo: mockJumpTo,
        retry: mockRetryMap,
        setUserLocation: jest.fn(),
        setSpots: jest.fn(),
        setSelected: mockSetSelected,
        setMunicipalFacilities: mockSetMunicipalFacilities,
        setSelectedMunicipal: mockSetSelectedMunicipal,
        setDestinationMarker: jest.fn(),
        setParkedCarMarker: jest.fn(),
        setRecommendedHighlights: jest.fn(),
      }));
      return <ReactNative.View testID="map-surface" />;
    }),
  };
});

jest.mock('@/features/map/hooks', () => ({
  useLocation: () => mockLocation(),
  useAccessPolicy: () => mockPolicy(),
  useNearbySpots: (...args: unknown[]) => mockNearbySpots(...args),
  useNearbyMunicipalFacilities: (...args: unknown[]) => mockNearbyMunicipal(...args),
  usePlaceSearch: () => ({ data: [], isFetching: false }),
  useRecentSearches: () => ({ recent: [], push: jest.fn() }),
}));

jest.mock('@/features/smart-return/useSmartReturn', () => ({
  useSmartReturn: () => ({ data: null }),
  useSmartReturnMutations: () => ({
    leftByCar: { isPending: false, mutate: jest.fn() },
    notByCar: { isPending: false, mutate: jest.fn() },
  }),
  todayAt: jest.fn(),
  todayKey: () => '2026-08-06',
}));

jest.mock('@/features/smart-return/MorningPromptModal', () => ({
  MorningPromptModal: () => null,
}));

jest.mock('@/features/parking/ActiveParkingSessionBanner', () => ({
  ActiveParkingSessionBanner: () => null,
}));

jest.mock('@/features/parking/useActiveParkingSession', () => ({
  useActiveParkingSession: () => ({
    data: null,
    isPending: false,
    isError: false,
    isFetching: false,
    isSuccess: true,
    refetch: jest.fn(),
  }),
}));

jest.mock('@/features/parking/ParkHereStartControl', () => ({
  ParkHereStartControl: () => null,
}));

jest.mock('@/features/share/shareSheetStore', () => ({
  useShareSheetStore: (selector: (s: { open: () => void }) => unknown) =>
    selector({ open: jest.fn() }),
}));

jest.mock('@/services/jsonStore', () => ({
  readJson: jest.fn(async () => null),
  writeJson: jest.fn(async () => undefined),
}));

import { DEFAULT_MUNICIPAL_MAP_FILTERS } from '@/features/municipal/municipalFilterModel';
import { useMunicipalFilterStore } from '@/features/municipal/municipalFilterStore';
import { useAuthStore } from '@/state/authStore';
import MapScreen from '../../../../app/(main)/(tabs)/map';

const facility: MunicipalFacility = {
  id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
  displayName: 'Kadıköy Otoparkı',
  operatorName: null,
  facilityType: 'OFF_STREET',
  addressText: 'Kadıköy',
  latitude: 38.4239,
  longitude: 27.1431,
  capacityTotal: 100,
  availableSpaces: null,
  occupiedSpaces: null,
  freshness: 'UNAVAILABLE',
  attribution: 'OpenStreetMap contributors',
  sourceLabel: 'OpenStreetMap contributors / Geofabrik GmbH',
  lastUpdatedAt: null,
  contributingSourceKeys: ['osm-geofabrik-turkey'],
  selectedFieldProvenanceSummary: null,
  registryConfidenceOrReviewStatus: null,
  availabilitySource: null,
  availabilityFreshness: 'UNAVAILABLE',
  availabilityObservationTimestamp: null,
  accessClassification: 'RESIDENTS',
};

const spot: PublicSpot = {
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
  expiresAt: '2999-01-01T00:00:00Z',
  createdAt: '2026-11-30T10:00:00Z',
  updatedAt: '2026-11-30T10:00:00Z',
};

const errorBody = (code: string) => ({
  code,
  message: code,
  traceId: 'trace-test',
  timestamp: '2026-11-30T10:00:00Z',
});

function healthy<T>(data: T) {
  return {
    data,
    isSuccess: true,
    isError: false,
    isFetching: false,
    fetchStatus: 'idle',
    error: null,
    refetch: jest.fn(),
    dataUpdatedAt: Date.now(),
  };
}

function loadFailed(error: unknown, refetch = jest.fn()) {
  return {
    data: undefined,
    isSuccess: false,
    isError: true,
    isFetching: false,
    fetchStatus: 'idle',
    error,
    refetch,
    dataUpdatedAt: 0,
  };
}

function locatedAt(position: { lat: number; lng: number } | null, overrides = {}) {
  return {
    status: 'granted',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position,
    accuracy: position ? 12 : null,
    error: null,
    request: jest.fn(async () => position),
    refresh: jest.fn(async () => position),
    ...overrides,
  };
}

function lastMunicipalMarkers(): { id: string; accessibilityLabel: string }[] {
  const calls = mockSetMunicipalFacilities.mock.calls;
  return (calls[calls.length - 1]?.[0] ?? []) as { id: string; accessibilityLabel: string }[];
}

describe('MapScreen discovery (#683)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMapSurfaceProps.current = {};
    mockMunicipalDiscovery.mockReturnValue(true);
    mockLocation.mockReturnValue(locatedAt({ lat: 38.4237, lng: 27.1428 }));
    mockPolicy.mockReturnValue({
      data: { currentLevel: 1, searchRadiusMeters: 800, resultLimit: 3, dailyViewLimit: 40 },
      isError: false,
    });
    mockNearbySpots.mockReturnValue(healthy([spot]));
    mockNearbyMunicipal.mockReturnValue(healthy([facility]));
    useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'demo@parkio.dev', displayName: 'Demo', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
  });

  describe('MAP-04: municipal results are not capped by gamification level', () => {
    it('asks for up to 100 facilities, and for community spots as the web does at every level', async () => {
      const { getByTestId, getByLabelText } = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(getByTestId('map-surface')).toBeTruthy());
      const municipalCalls = mockNearbyMunicipal.mock.calls.filter((call) => call[0] != null);
      expect(municipalCalls[municipalCalls.length - 1]?.[2]).toBe(100);
      const spotCalls = mockNearbySpots.mock.calls.filter((call) => call[0] != null);
      // MM-8: level 1 here gives 800 m and three results, and no service enforces a level.
      expect(spotCalls[spotCalls.length - 1]?.slice(1, 3)).toEqual([1000, 10]);
      expect(getByLabelText('1 km içinde aranıyor')).toBeTruthy();
    });
  });

  describe('MAP-06: access restrictions on the marker label', () => {
    it('names the restriction in the municipal marker label', async () => {
      renderWithProviders(<MapScreen />);
      await waitFor(() => expect(lastMunicipalMarkers()).toHaveLength(1));
      expect(lastMunicipalMarkers()[0]?.accessibilityLabel).toContain('Yalnızca sakinler');
    });
  });

  describe('MAP-02: the municipal banner tells loading and errors from "none nearby"', () => {
    it('says municipal parking is loading', async () => {
      mockNearbyMunicipal.mockReturnValue({
        ...loadFailed(null),
        isError: false,
        isFetching: true,
        fetchStatus: 'fetching',
      });
      const { getByText, queryByText } = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(getByText('Belediye otoparkları yükleniyor…')).toBeTruthy());
      expect(queryByText('Yakında belediye otoparkı bulunamadı')).toBeNull();
    });

    it('says municipal parking could not be loaded, and retries', async () => {
      const refetch = jest.fn();
      mockNearbyMunicipal.mockReturnValue(
        loadFailed(new ServerError(503, errorBody('SERVICE_UNAVAILABLE')), refetch),
      );
      const { getByText, getByLabelText, queryByText } = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(getByText('Belediye otoparkları yüklenemedi.')).toBeTruthy());
      expect(queryByText('Yakında belediye otoparkı bulunamadı')).toBeNull();
      fireEvent.press(getByLabelText('Belediye otoparklarını tekrar deneyin'));
      expect(refetch).toHaveBeenCalledTimes(1);
    });

    it('says to wait on a rate limit', async () => {
      mockNearbyMunicipal.mockReturnValue(loadFailed(new RateLimitError(errorBody('RATE_LIMITED'))));
      const { getByText } = renderWithProviders(<MapScreen />);
      await waitFor(() =>
        expect(getByText('Çok fazla istek gönderildi. Biraz bekleyip tekrar deneyin.')).toBeTruthy(),
      );
    });

    it('says the device is offline while the query waits for a connection', async () => {
      mockNearbyMunicipal.mockReturnValue({ ...loadFailed(null), isError: false, fetchStatus: 'paused' });
      const { getAllByText } = renderWithProviders(<MapScreen />);
      await waitFor(() =>
        expect(getAllByText('Çevrimdışısınız. Bağlantınız gelince tekrar deneyin.').length).toBe(1),
      );
    });

    it('says the device is offline when a new area waits behind the previous area', async () => {
      mockNearbyMunicipal.mockReturnValue({
        ...healthy([facility]),
        isPlaceholderData: true,
        fetchStatus: 'paused',
      });
      const { findByText } = renderWithProviders(<MapScreen />);
      expect(await findByText('Çevrimdışısınız. Bağlantınız gelince tekrar deneyin.')).toBeTruthy();
    });

    it('still says none is nearby after a successful empty answer', async () => {
      mockNearbyMunicipal.mockReturnValue(healthy([]));
      const { getByText } = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(getByText('Yakında belediye otoparkı bulunamadı')).toBeTruthy());
    });
  });

  describe('MAP-09: community-spot load errors are visible', () => {
    it('explains a failed spot load and retries instead of showing an empty map', async () => {
      const refetch = jest.fn();
      mockNearbySpots.mockReturnValue(
        loadFailed(new ServerError(500, errorBody('INTERNAL_ERROR')), refetch),
      );
      const { getByText, getByLabelText, queryByText } = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(getByText('Topluluk park yerleri yüklenemedi.')).toBeTruthy());
      expect(queryByText('Bu bölgede henüz güncel boş yer bildirimi yok.')).toBeNull();
      fireEvent.press(getByLabelText('Topluluk park yerlerini tekrar deneyin'));
      expect(refetch).toHaveBeenCalledTimes(1);
    });

    it('says the device is offline when the server cannot be reached', async () => {
      mockNearbySpots.mockReturnValue(loadFailed(new NetworkError()));
      const { getAllByText } = renderWithProviders(<MapScreen />);
      await waitFor(() =>
        expect(getAllByText('Çevrimdışısınız. Bağlantınız gelince tekrar deneyin.').length).toBe(1),
      );
    });

    it('keeps the daily view-limit card for a view-limit error', async () => {
      mockNearbySpots.mockReturnValue(loadFailed(new RateLimitError(errorBody('DAILY_VIEW_LIMIT_REACHED'))));
      const { getByText, queryByText } = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(getByText('Bugünlük görüntüleme hakkınız doldu')).toBeTruthy());
      expect(queryByText('Topluluk park yerleri yüklenemedi.')).toBeNull();
    });
  });

  describe('MAP-05: location failures are explained and area search still works', () => {
    it('explains a denied permission and lets the user search the visible area', async () => {
      mockLocation.mockReturnValue(
        locatedAt(null, {
          status: 'denied',
          canAskAgain: false,
          getCanAskAgain: () => false,
          error: 'denied',
          request: jest.fn(async () => null),
        }),
      );
      // #683 review: after "Devam" → deny, no need to dismiss the permission card first.
      const { getByText, getByLabelText } = renderWithProviders(<MapScreen />);
      await waitFor(() =>
        expect(
          getByText('Konum izni verilmedi. Haritayı kaydırıp bu bölgede arayabilirsiniz.'),
        ).toBeTruthy(),
      );
      fireEvent.press(getByLabelText('Bu bölgede ara'));
      await waitFor(() => {
        const centers = mockNearbySpots.mock.calls.map((call) => call[0]).filter(Boolean);
        expect(centers[centers.length - 1]).toEqual(DEFAULT_MAP_CENTER);
      });
    });

    it('says why when the locate control finds no position', async () => {
      // An earlier fix set the search center; this refresh fails.
      mockLocation.mockReturnValue(
        locatedAt({ lat: 38.4237, lng: 27.1428 }, {
          error: 'unavailable',
          refresh: jest.fn(async () => null),
        }),
      );
      const { getAllByLabelText, getByText, queryByText } = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(mockNearbySpots.mock.calls.some((call) => call[0] != null)).toBe(true));
      expect(
        queryByText('Konumunuz alınamadı. Haritayı kaydırıp bu bölgede arayabilirsiniz.'),
      ).toBeNull();
      const locateControls = getAllByLabelText('Konumuma git');
      await act(async () => {
        fireEvent.press(locateControls[locateControls.length - 1]!);
      });
      expect(
        getByText('Konumunuz alınamadı. Haritayı kaydırıp bu bölgede arayabilirsiniz.'),
      ).toBeTruthy();
    });

    it('explains a missing fix and still offers area search', async () => {
      mockLocation.mockReturnValue(locatedAt(null, { error: 'unavailable' }));
      const { getByText, getByLabelText } = renderWithProviders(<MapScreen />);
      await waitFor(() =>
        expect(
          getByText('Konumunuz alınamadı. Haritayı kaydırıp bu bölgede arayabilirsiniz.'),
        ).toBeTruthy(),
      );
      expect(getByLabelText('Bu bölgede ara')).toBeTruthy();
    });
  });

  describe('MAP-11: a list works when the map cannot render', () => {
    it('lists nearby facilities and spots, and opens their detail screens', async () => {
      const { getByText, getByTestId } = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(getByTestId('map-surface')).toBeTruthy());
      await act(async () => {
        (mockMapSurfaceProps.current.onError as (code: string) => void)('webgl-unavailable');
      });
      expect(getByText('Yakındaki park yerleri')).toBeTruthy();
      fireEvent.press(getByText('Kadıköy Otoparkı'));
      expect(mockPush).toHaveBeenCalledWith(
        expect.objectContaining({
          pathname: '/(main)/facilities/[id]',
          params: expect.objectContaining({ id: facility.id }),
        }),
      );
      fireEvent.press(getByText('Örnek Sokak'));
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/(main)/spots/[id]',
        params: { id: spot.id },
      });
    });

    async function showList() {
      const view = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(view.getByTestId('map-surface')).toBeTruthy());
      await act(async () => {
        (mockMapSurfaceProps.current.onError as (code: string) => void)('webgl-unavailable');
      });
      return view;
    }

    // #669 with #683: the list ages a cached live reading, as the markers and the sheet do.
    it('shows an aged live reading as out of date in the list', async () => {
      const observedAtMs = Date.now() - 16 * 60_000;
      const observedAt = new Date(observedAtMs).toISOString();
      const liveFacility: MunicipalFacility = {
        ...facility,
        availableSpaces: 45,
        occupiedSpaces: 55,
        freshness: 'LIVE',
        availabilityFreshness: 'LIVE',
        availabilitySource: 'istanbul-ispark-parks',
        lastUpdatedAt: observedAt,
        availabilityObservationTimestamp: observedAt,
      };
      // The answer arrived as the reading was observed, and no refetch has succeeded since.
      mockNearbyMunicipal.mockReturnValue({ ...healthy([liveFacility]), dataUpdatedAt: observedAtMs });
      const { getByTestId } = await showList();
      const list = within(getByTestId('map-list-fallback'));
      expect(list.getByText(/Güncel değil/)).toBeTruthy();
      expect(list.queryByText(/Canlı/)).toBeNull();
    });

    // #683 review: "Bu bölgede gösterilecek sonuç yok." only after a search answered with nothing.
    it('says results are loading, not that there are none', async () => {
      const loading = { ...healthy(undefined), isSuccess: false, isFetching: true, fetchStatus: 'fetching' };
      mockNearbySpots.mockReturnValue(loading);
      mockNearbyMunicipal.mockReturnValue(loading);
      const { getByText, queryByText } = await showList();
      expect(getByText('Sonuçlar yükleniyor…')).toBeTruthy();
      expect(queryByText('Bu bölgede gösterilecek sonuç yok.')).toBeNull();
    });

    it('says the results could not be loaded, and retries', async () => {
      const refetchSpots = jest.fn();
      const refetchMunicipal = jest.fn();
      mockNearbySpots.mockReturnValue(loadFailed(new ServerError(503, errorBody('UNAVAILABLE')), refetchSpots));
      mockNearbyMunicipal.mockReturnValue(loadFailed(new ServerError(503, errorBody('UNAVAILABLE')), refetchMunicipal));
      const { getByText, getByTestId, queryByText } = await showList();
      expect(getByText('Sonuçlar yüklenemedi.')).toBeTruthy();
      expect(queryByText('Bu bölgede gösterilecek sonuç yok.')).toBeNull();
      fireEvent.press(getByTestId('map-list-retry'));
      expect(refetchSpots).toHaveBeenCalled();
      expect(refetchMunicipal).toHaveBeenCalled();
    });

    it('asks for a location or an area before any search', async () => {
      mockLocation.mockReturnValue(locatedAt(null, { status: 'unknown' }));
      const { getByText, queryByText } = await showList();
      expect(getByText('Sonuçları görmek için konumunuzu kullanın ya da bir yer arayın.')).toBeTruthy();
      expect(queryByText('Bu bölgede gösterilecek sonuç yok.')).toBeNull();
    });

    it('still says there are none after a search answered with nothing', async () => {
      mockNearbySpots.mockReturnValue(healthy([]));
      mockNearbyMunicipal.mockReturnValue(healthy([]));
      const { getByText } = await showList();
      expect(getByText('Bu bölgede gösterilecek sonuç yok.')).toBeTruthy();
    });

    // #683 review: the reloaded map document starts empty at the default center.
    // #723: the list says the daily view limit was reached; it is not a rate limit to wait out.
    it('says the daily view limit in the list, not a rate limit', async () => {
      mockNearbySpots.mockReturnValue(loadFailed(new RateLimitError(errorBody('DAILY_VIEW_LIMIT_REACHED'))));
      const { getByTestId } = await showList();
      const list = within(getByTestId('map-list-fallback'));
      expect(
        list.getByText('Bugünlük görüntüleme hakkınız doldu. Topluluk park yerlerini yarın yeniden görebilirsiniz.'),
      ).toBeTruthy();
      expect(list.queryByText('Çok fazla istek gönderildi. Biraz bekleyip tekrar deneyin.')).toBeNull();
      expect(list.queryByText('Bu bölgede gösterilecek sonuç yok.')).toBeNull();
      // Municipal parking is not limited, so it is still listed.
      expect(list.getByText('Kadıköy Otoparkı')).toBeTruthy();
    });

    it('sends the markers and the camera again when the map comes back', async () => {
      const { getByText } = await showList();
      fireEvent.press(getByText('Haritayı yeniden deneyin'));
      expect(mockRetryMap).toHaveBeenCalled();
      mockSetMunicipalFacilities.mockClear();
      mockJumpTo.mockClear();
      await act(async () => {
        (mockMapSurfaceProps.current.onReady as () => void)();
      });
      expect(lastMunicipalMarkers().map((marker) => marker.id)).toEqual([facility.id]);
      expect(mockJumpTo).toHaveBeenCalledWith(
        expect.objectContaining({ lat: 38.4237, lng: 27.1428 }),
      );
    });
  });

  // Pins have no order that a screen reader could follow, and the list came only when the map had failed.
  describe('AY-21: the places as a list for whoever asks for it', () => {
    afterEach(() => jest.restoreAllMocks());

    const carPark = (id: string, displayName: string, more: Partial<MunicipalFacility> = {}) => ({
      ...facility,
      id: `70db58f2-4cca-4010-9315-fa46b30fba${id}`,
      displayName,
      ...more,
    });

    async function openList() {
      const view = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(view.getByTestId('map-surface')).toBeTruthy());
      fireEvent.press(view.getByRole('button', { name: 'Liste' }));
      return { ...view, list: within(view.getByTestId('map-list-fallback')) };
    }

    it('opens it at one press, by distance, and gives the map back at another', async () => {
      mockNearbyMunicipal.mockReturnValue(
        healthy([
          carPark('01', 'Uzak Otopark', { latitude: 38.4301 }),
          carPark('02', 'Yakın Otopark', { latitude: 38.4238 }),
        ]),
      );
      const move = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
      move.mockClear();
      const view = await openList();

      expect(view.list.getAllByRole('button').map((row) => row.props.accessibilityLabel)).toEqual([
        expect.stringMatching(/^Yakın Otopark, \d+ m · /),
        expect.stringMatching(/^Uzak Otopark, \d+ m · /),
        expect.stringMatching(/^Örnek Sokak, \d+ m · /),
      ]);
      expect(view.list.getByRole('header', { name: 'Yakındaki park yerleri' }).props.accessible).toBe(true);
      expect(move.mock.calls).toEqual([[expect.anything(), 'focus']]);
      // The map lies behind it, in order.
      expect(mockMapSurfaceProps.current.covered).toBe(true);
      expect(view.queryByText(/Harita bu cihazda gösterilemiyor/)).not.toBeOnTheScreen();

      fireEvent.press(view.getByRole('button', { name: 'Harita' }));
      expect(view.queryByTestId('map-list-fallback')).not.toBeOnTheScreen();
      expect(mockMapSurfaceProps.current.covered).toBe(false);
      expect(view.getByRole('button', { name: 'Liste' })).toBeOnTheScreen();
    });

    it('lists what the filters of the map let through, and leaves them at hand', async () => {
      const readAt = new Date().toISOString();
      mockNearbyMunicipal.mockReturnValue(
        healthy([
          facility,
          carPark('03', 'Canlı Otopark', {
            availableSpaces: 45,
            occupiedSpaces: 55,
            freshness: 'LIVE',
            availabilityFreshness: 'LIVE',
            availabilitySource: 'istanbul-ispark-parks',
            lastUpdatedAt: readAt,
            availabilityObservationTimestamp: readAt,
          }),
        ]),
      );
      useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, occupancy: 'live', hydrated: true });
      const view = await openList();
      expect(view.list.getByText('Canlı Otopark')).toBeOnTheScreen();
      expect(view.list.queryByText('Kadıköy Otoparkı')).not.toBeOnTheScreen();
      expect(view.getByRole('button', { name: /^Belediye filtreleri/ })).toBeOnTheScreen();
    });

    it('closes with Android Back before the app does', async () => {
      const handlers: (() => boolean | null | undefined)[] = [];
      jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
        handlers.push(handler);
        return { remove: () => void handlers.splice(handlers.indexOf(handler), 1) };
      });
      const view = await openList();
      let handled: boolean | null | undefined;
      act(() => {
        handled = handlers.at(-1)?.();
      });
      expect(handled).toBe(true);
      expect(view.queryByTestId('map-list-fallback')).not.toBeOnTheScreen();
    });

    // On a small screen with large text the cards reach down to it, and it would lie on their words and buttons.
    it('has its button among the cards where they leave it no room, but not for a screen reader', async () => {
      const listeners = jest.spyOn(AccessibilityInfo, 'addEventListener');
      const view = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(view.getByTestId('map-surface')).toBeTruthy());
      const lay = (testID: string, y: number, height: number) =>
        fireEvent(view.getByTestId(testID), 'layout', { nativeEvent: { layout: { x: 0, y, width: 300, height } } });
      const listButton = () => view.queryByTestId('map-list-toggle');
      const entry = () => within(view.getByTestId('map-top-overlay')).queryByRole('button', { name: 'Liste' });
      const { top } = StyleSheet.flatten(view.getByTestId('map-top-overlay').props.style as never) as { top: number };

      lay('map-locate-column', 400, 48);
      lay('map-top-overlay', top, 400 - top);
      expect(listButton()).toBeOnTheScreen();
      // Very large text makes the button, and so the row, higher; the row stands on its lower edge.
      lay('map-locate-column', 392, 56);
      expect(listButton()).toBeOnTheScreen();
      expect(entry()).not.toBeOnTheScreen();
      lay('map-top-overlay', top, 401 - top);
      expect(listButton()).not.toBeOnTheScreen();
      expect(entry()).toBeOnTheScreen();
      const buttons = within(view.getByTestId('map-locate-column'));
      expect(buttons.getByLabelText('Konumuma git')).toBeOnTheScreen();

      const heard = listeners.mock.calls as unknown as [string, (on: boolean) => void][];
      const tell = (on: boolean) => heard.forEach(([event, hear]) => event === 'screenReaderChanged' && hear(on));
      act(() => tell(true));
      expect(listButton()).toBeOnTheScreen();
      expect(entry()).not.toBeOnTheScreen();
      act(() => tell(false));
      expect(listButton()).not.toBeOnTheScreen();

      fireEvent.press(entry()!);
      expect(view.getByTestId('map-list-fallback')).toBeOnTheScreen();
      expect(entry()).not.toBeOnTheScreen();
      fireEvent.press(view.getByRole('button', { name: 'Harita' }));
      expect(view.queryByTestId('map-list-fallback')).not.toBeOnTheScreen();
      expect(entry()).toBeOnTheScreen();
      act(() => (mockMapSurfaceProps.current.onSpotTap as (id: string) => void)(spot.id));
      expect(entry()).not.toBeOnTheScreen();
    });

    it('shows no way to a map that cannot be drawn, and leaves a screen reader where it is', async () => {
      const move = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
      move.mockClear();
      const view = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(view.getByTestId('map-surface')).toBeTruthy());
      await act(async () => {
        (mockMapSurfaceProps.current.onError as (code: string) => void)('webgl-unavailable');
      });
      expect(view.getByTestId('map-list-fallback')).toBeOnTheScreen();
      expect(view.queryByRole('button', { name: /^(Harita|Liste)$/ })).not.toBeOnTheScreen();
      expect(move).not.toHaveBeenCalled();
    });
  });

  // The searches ask again by themselves every half minute. One without an answer so far goes back to "loading"
  // each time, so its notice went, came back, and would be read out again.
  describe('AY-16: what is said when a search fails', () => {
    afterEach(() => jest.restoreAllMocks());

    const FAILED = 'Topluluk park yerleri yüklenemedi.';
    const OFFLINE = 'Çevrimdışısınız. Bağlantınız gelince tekrar deneyin.';
    const failed = (refetch?: jest.Mock) =>
      loadFailed(new ServerError(500, errorBody('INTERNAL_ERROR')), refetch);
    const askingAgain = () => ({
      ...loadFailed(null),
      isError: false,
      isFetching: true,
      fetchStatus: 'fetching',
    });

    it('stays on the screen while the search asks again by itself, and is said once', async () => {
      const said = listenOnIos();
      const times = () => said().filter((message) => message === FAILED).length;
      mockNearbySpots.mockReturnValue(failed());
      const view = renderWithProviders(<MapScreen />);
      expect(await view.findByText(FAILED)).toBeOnTheScreen();
      expect(times()).toBe(1);

      for (const state of [askingAgain(), failed(), askingAgain(), failed()]) {
        mockNearbySpots.mockReturnValue(state);
        view.rerender(<MapScreen />);
        expect(view.getByText(FAILED)).toBeOnTheScreen();
      }
      expect(times()).toBe(1);
    });

    it('is said again when the person asked again', async () => {
      const said = listenOnIos();
      let answered: () => void = () => undefined;
      const refetch = jest.fn(() => new Promise<void>((resolve) => { answered = resolve; }));
      mockNearbySpots.mockReturnValue(failed(refetch));
      const view = renderWithProviders(<MapScreen />);
      const retry = await view.findByLabelText('Topluluk park yerlerini tekrar deneyin');
      mockNearbySpots.mockReturnValue(askingAgain());
      fireEvent.press(retry);
      expect(view.queryByText(FAILED)).not.toBeOnTheScreen();

      mockNearbySpots.mockReturnValue(failed());
      await act(async () => answered());
      expect(view.getByText(FAILED)).toBeOnTheScreen();
      expect(said().filter((message) => message === FAILED)).toHaveLength(2);
    });

    // The cards above the list have said it.
    it.each([
      ['a search that failed', 'Sonuçlar yüklenemedi.', () => [failed(), healthy([facility])]],
      ['a search without a result', 'Bu bölgede gösterilecek sonuç yok.', () => [healthy([]), healthy([])]],
      [
        'the limit of the day',
        'Bugünlük görüntüleme hakkınız doldu. Topluluk park yerlerini yarın yeniden görebilirsiniz.',
        () => [loadFailed(new RateLimitError(errorBody('DAILY_VIEW_LIMIT_REACHED'))), healthy([facility])],
      ],
    ])('is not said once more by the list that opens under it: %s', async (_name, words, answers) => {
      const said = listenOnIos();
      const [spots, carParks] = answers();
      mockNearbySpots.mockReturnValue(spots);
      mockNearbyMunicipal.mockReturnValue(carParks);
      const view = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(view.getByTestId('map-surface')).toBeTruthy());
      const before = said();

      fireEvent.press(view.getByRole('button', { name: 'Liste' }));
      expect(within(view.getByTestId('map-list-fallback')).getByText(words)).toBeOnTheScreen();
      expect(said()).toEqual(before);
    });

    it('is one notice for both searches when the phone is offline, and one retry', async () => {
      const said = listenOnIos();
      const refetchSpots = jest.fn();
      const refetchCarParks = jest.fn();
      const waiting = (refetch: jest.Mock) => ({
        ...loadFailed(null, refetch),
        isError: false,
        fetchStatus: 'paused',
      });
      mockNearbySpots.mockReturnValue(waiting(refetchSpots));
      mockNearbyMunicipal.mockReturnValue(waiting(refetchCarParks));
      const view = renderWithProviders(<MapScreen />);
      expect(await view.findAllByText(OFFLINE)).toHaveLength(1);
      expect(said().filter((message) => message === OFFLINE)).toHaveLength(1);

      fireEvent.press(view.getByRole('button', { name: 'Tekrar deneyin' }));
      expect(refetchSpots).toHaveBeenCalledTimes(1);
      expect(refetchCarParks).toHaveBeenCalledTimes(1);
    });
  });

  // #723: a reloaded map document starts empty, so the selection is sent again with the markers.
  describe('the selection survives a map reload', () => {
    async function reloadMap() {
      await act(async () => {
        (mockMapSurfaceProps.current.onReady as () => void)();
      });
    }

    it('highlights the selected spot again', async () => {
      const { getByTestId } = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(getByTestId('map-surface')).toBeTruthy());
      await act(async () => {
        (mockMapSurfaceProps.current.onSpotTap as (id: string) => void)(spot.id);
      });
      expect(mockSetSelected).toHaveBeenLastCalledWith(spot.id);
      mockSetSelected.mockClear();
      await reloadMap();
      expect(mockSetSelected).toHaveBeenCalledWith(spot.id);
    });

    it('highlights the selected facility again', async () => {
      const { getByTestId } = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(getByTestId('map-surface')).toBeTruthy());
      await act(async () => {
        (mockMapSurfaceProps.current.onMunicipalTap as (id: string) => void)(facility.id);
      });
      expect(mockSetSelectedMunicipal).toHaveBeenLastCalledWith(facility.id);
      mockSetSelectedMunicipal.mockClear();
      await reloadMap();
      expect(mockSetSelectedMunicipal).toHaveBeenCalledWith(facility.id);
    });
  });
  describe('MMAP-18: the empty-area sheet closes for one area', () => {
    const EMPTY = 'Bu bölgede henüz güncel boş yer bildirimi yok.';
    const locateBottom = (getByTestId: (id: string) => { props: { [name: string]: unknown } }) =>
      (StyleSheet.flatten(getByTestId('map-locate-column').props['style'] as never) as { bottom?: number }).bottom;

    it('lowers the locate button when closed and explains the next empty area again', async () => {
      mockNearbySpots.mockReturnValue(healthy([]));
      mockNearbyMunicipal.mockReturnValue(healthy([]));
      mockLocation.mockReturnValue(
        locatedAt({ lat: 38.4237, lng: 27.1428 }, { refresh: jest.fn(async () => ({ lat: 38.4301, lng: 27.1501 })) }),
      );
      const { getByText, queryByText, getByTestId } = renderWithProviders(<MapScreen />);
      await waitFor(() => expect(getByText(EMPTY)).toBeTruthy());
      expect(locateBottom(getByTestId)).toBe(128);

      fireEvent.press(within(getByTestId('map-area-status-sheet')).getByLabelText('Kapat'));
      expect(queryByText(EMPTY)).toBeNull();
      expect(locateBottom(getByTestId)).toBe(24);

      await act(async () => {
        fireEvent.press(within(getByTestId('map-locate-column')).getByLabelText('Konumuma git'));
      });
      await waitFor(() => expect(getByText(EMPTY)).toBeTruthy());
      expect(locateBottom(getByTestId)).toBe(128);
    });
  });
});
