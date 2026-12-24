import type { MunicipalFacility, PublicSpot } from '@parkio/types';
import React from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';

const mockMunicipalDiscovery = jest.fn(() => true);
const mockNearbyMunicipal = jest.fn();
const mockNearbySpots = jest.fn();
const mockSetMunicipalFacilities = jest.fn();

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
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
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
    MapSurface: ReactLocal.forwardRef((_props: unknown, ref: React.Ref<unknown>) => {
      ReactLocal.useImperativeHandle(ref, () => ({
        flyTo: jest.fn(),
        setUserLocation: jest.fn(),
        setSpots: jest.fn(),
        setSelected: jest.fn(),
        setMunicipalFacilities: mockSetMunicipalFacilities,
        setSelectedMunicipal: jest.fn(),
        setDestinationMarker: jest.fn(),
        setParkedCarMarker: jest.fn(),
        setRecommendedHighlights: jest.fn(),
      }));
      return <ReactNative.View testID="map-surface" />;
    }),
  };
});

jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({
    status: 'granted',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position: { lat: 38.4237, lng: 27.1428 },
    accuracy: 12,
    request: jest.fn(async () => ({ lat: 38.4237, lng: 27.1428 })),
    refresh: jest.fn(async () => ({ lat: 38.4237, lng: 27.1428 })),
  }),
  useAccessPolicy: () => ({
    data: {
      currentLevel: 1,
      searchRadiusMeters: 800,
      resultLimit: 50,
      dailyViewLimit: 40,
    },
    isError: false,
  }),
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

const OBSERVED_AT = '2026-11-30T10:00:00Z';
const OBSERVED_MS = Date.parse(OBSERVED_AT);

const liveFacility: MunicipalFacility = {
  id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
  displayName: 'Kadıköy Otoparkı',
  operatorName: null,
  facilityType: 'OFF_STREET',
  addressText: 'Kadıköy',
  latitude: 38.4239,
  longitude: 27.1431,
  capacityTotal: 100,
  availableSpaces: 45,
  occupiedSpaces: 55,
  freshness: 'LIVE',
  attribution: 'ISPARK',
  sourceLabel: 'Istanbul Buyuksehir Belediyesi / ISPARK',
  lastUpdatedAt: OBSERVED_AT,
  contributingSourceKeys: ['istanbul-ispark-parks'],
  selectedFieldProvenanceSummary: null,
  registryConfidenceOrReviewStatus: null,
  availabilitySource: 'istanbul-ispark-parks',
  availabilityFreshness: 'LIVE',
  availabilityObservationTimestamp: OBSERVED_AT,
  accessClassification: 'PUBLIC',
};

const spot: PublicSpot = {
  id: '0b8f6c3a-0000-0000-0000-000000000010',
  mediaId: '0b8f6c3a-0000-0000-0000-000000000011',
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
  createdAt: OBSERVED_AT,
  updatedAt: OBSERVED_AT,
};

function healthy<T>(data: T) {
  return { data, isSuccess: true, isError: false, isFetching: false, error: null, refetch: jest.fn() };
}

function refetchFailed<T>(data: T, refetch = jest.fn()) {
  return {
    data,
    isSuccess: false,
    isError: true,
    isFetching: false,
    error: new Error('Service unavailable'),
    refetch,
  };
}

interface BridgeMarker {
  id: string;
  occupancyKind: string;
}

function lastMunicipalMarkers(): BridgeMarker[] {
  const calls = mockSetMunicipalFacilities.mock.calls;
  return (calls[calls.length - 1]?.[0] ?? []) as BridgeMarker[];
}

describe('MapScreen keeps cached discovery honest (#669)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMunicipalDiscovery.mockReturnValue(true);
    mockNearbySpots.mockReturnValue(healthy([spot]));
    mockNearbyMunicipal.mockReturnValue(healthy([liveFacility]));
    useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'demo@parkio.dev', displayName: 'Demo', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps cached municipal results and says they could not be refreshed', async () => {
    const refetch = jest.fn();
    mockNearbyMunicipal.mockReturnValue(refetchFailed([liveFacility], refetch));

    const { getByText } = renderWithProviders(<MapScreen />);

    await waitFor(() => {
      expect(
        getByText('Harita sonuçları yenilenemedi. Gösterilen bilgiler güncel olmayabilir.'),
      ).toBeTruthy();
    });
    expect(lastMunicipalMarkers().map((marker) => marker.id)).toEqual([liveFacility.id]);
    fireEvent.press(getByText('Tekrar deneyin'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('says when community spots could not be refreshed', async () => {
    const refetch = jest.fn();
    mockNearbySpots.mockReturnValue(refetchFailed([spot], refetch));

    const { getByText } = renderWithProviders(<MapScreen />);

    await waitFor(() => {
      expect(
        getByText('Harita sonuçları yenilenemedi. Gösterilen bilgiler güncel olmayabilir.'),
      ).toBeTruthy();
    });
    fireEvent.press(getByText('Tekrar deneyin'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  describe('another try after a failed refresh', () => {
    const FAILED = 'Harita sonuçları yenilenemedi. Gösterilen bilgiler güncel olmayabilir.';
    let settle: (answer: { isError: boolean }) => void;
    const refetch = jest.fn(() => new Promise((resolve) => (settle = resolve)));
    const again = () => screen.getByRole('button', { name: 'Tekrar deneyin' });
    beforeEach(() => {
      refetch.mockClear();
      mockNearbySpots.mockReturnValue(refetchFailed([spot], refetch));
      mockNearbyMunicipal.mockReturnValue(refetchFailed([liveFacility], jest.fn(async () => ({ isError: false }))));
    });

    it('is said when it fails too, a search that fails once more by itself is not', async () => {
      const announced = listenOnIos();
      const said = () => announced().filter((message) => message === FAILED).length;
      const { rerender } = renderWithProviders(<MapScreen />);
      expect(said()).toBe(1);
      mockNearbySpots.mockReturnValue(refetchFailed([spot], refetch));
      rerender(<MapScreen />);
      expect(said()).toBe(1);

      for (const isError of [true, false]) {
        fireEvent.press(again());
        await act(async () => settle({ isError }));
        expect(said()).toBe(2);
      }
      expect(refetch).toHaveBeenCalledTimes(2);
      jest.restoreAllMocks();
    });

    it('is seen on its button, beside the message', async () => {
      renderWithProviders(<MapScreen />);
      fireEvent.press(again());
      expect(again()).toBeBusy();
      expect(screen.getByText(FAILED)).toBeOnTheScreen();
      await act(async () => settle({ isError: true }));
      expect(again()).not.toBeBusy();
    });
  });

  it('shows no refresh notice while results refresh normally', async () => {
    const { getByTestId, queryByText } = renderWithProviders(<MapScreen />);
    await waitFor(() => expect(getByTestId('map-surface')).toBeTruthy());
    expect(
      queryByText('Harita sonuçları yenilenemedi. Gösterilen bilgiler güncel olmayabilir.'),
    ).toBeNull();
  });

  it('ages cached live occupancy on the markers as the clock runs, without a refetch', async () => {
    jest.useFakeTimers({ now: OBSERVED_MS + 60_000 });
    // The facilities arrived at the frozen "now"; no refetch follows.
    mockNearbyMunicipal.mockReturnValue({
      ...healthy([liveFacility]),
      dataUpdatedAt: OBSERVED_MS + 60_000,
    });

    renderWithProviders(<MapScreen />);

    await waitFor(() => {
      expect(lastMunicipalMarkers()[0]?.occupancyKind).toBe('live');
    });

    await act(async () => {
      jest.advanceTimersByTime(15 * 60_000);
    });

    expect(lastMunicipalMarkers()[0]?.occupancyKind).toBe('stale_live');
  });
});
