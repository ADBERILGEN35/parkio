import React, { useEffect, useState } from 'react';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import { NotFoundError, ServerError } from '@parkio/api-client';
import type { MunicipalFacility, PublicSpot } from '@parkio/types';
import { DEFAULT_MUNICIPAL_MAP_FILTERS } from '@/features/municipal/municipalFilterModel';
import { useMunicipalFilterStore } from '@/features/municipal/municipalFilterStore';
import { useAssistantDestinationStore } from '@/features/smart-parking-assistant/assistantStore';
import { tr } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockList = jest.fn();
const mockRecord = jest.fn();
const mockLocation = jest.fn();
const mockPush = jest.fn();
const mockBack = jest.fn();
const mockFlyTo = jest.fn();
const mockSheets = { opened: 0 };
const mockSpots: { current: PublicSpot[] } = { current: [] };
const mockParams: { current: Record<string, string> } = { current: {} };
const mockMapProps: { current: Record<string, (value?: unknown) => void> } = { current: {} };
const mockSearch: { current: { onSearchArea?: () => void } } = { current: {} };

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: true, smartParkingAssistant: true },
  },
}));
jest.mock('expo-router', () => ({
  Redirect: () => null,
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: mockBack, canGoBack: () => true }),
  useLocalSearchParams: () => mockParams.current,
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
    default: ReactLocal.forwardRef(({ children }: { children: React.ReactNode }, _ref: unknown) => {
      ReactLocal.useEffect(() => {
        mockSheets.opened += 1;
      }, []);
      return <ReactNative.View>{children}</ReactNative.View>;
    }),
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
        flyTo: mockFlyTo,
        jumpTo: jest.fn(),
        retry: jest.fn(),
        setUserLocation: jest.fn(),
        setSpots: jest.fn(),
        setSelected: jest.fn(),
        setMunicipalFacilities: jest.fn(),
        setSelectedMunicipal: jest.fn(),
        setDestinationMarker: jest.fn(),
        setParkedCarMarker: jest.fn(),
        setRecommendedHighlights: jest.fn(),
      }));
      return null;
    }),
  };
});
jest.mock('@/features/map/MapSearchOverlay', () => ({
  MapSearchOverlay: (props: typeof mockSearch.current) => {
    mockSearch.current = props;
    return null;
  },
}));
jest.mock('@/features/map/SpotSheet', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactNative = require('react-native');
  return {
    SpotSheet: ({ spot }: { spot: PublicSpot | null }) => (spot ? <ReactNative.View testID="spot-card" /> : null),
  };
});
jest.mock('@/features/map/hooks', () => ({
  ...jest.requireActual('@/features/map/hooks'),
  useLocation: () => mockLocation(),
  useAccessPolicy: () => ({ data: null }),
  useNearbySpots: () => ({
    data: mockSpots.current,
    isSuccess: true,
    isError: false,
    isFetching: false,
    isPlaceholderData: false,
    fetchStatus: 'idle',
    error: null,
    refetch: jest.fn(),
    dataUpdatedAt: 0,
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
    getNearbyMunicipalFacilitiesWithRoadsideFlag: () => mockList(),
    getMunicipalFacility: () => mockRecord(),
  },
  placesApi: {
    listSavedPlaces: async () => [],
    listFavouriteDestinations: async () => [],
    listRecentDestinations: async () => [],
    listFavouriteParking: async () => [
      { id: 'favourite-1', targetId: '70db58f2-4cca-4010-9315-fa46b30fba1e', createdAt: '2026-12-01T10:00:00Z' },
    ],
  },
}));

import { MunicipalFacilityDetailScreen } from '@/features/municipal/MunicipalFacilityDetailScreen';
import MapScreen from '../../../../app/(main)/(tabs)/map';

const HERE = { lat: 38.424, lng: 27.143 };
const saved: MunicipalFacility = {
  id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
  displayName: 'Örnek Katlı Otopark',
  operatorName: null,
  facilityType: 'OFF_STREET',
  addressText: 'Örnek adres',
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
/** İZUM's own record of the same car park: the list shows it in the place of the saved one. */
const twin = { ...saved, id: '1f0c2f5e-5b0a-4a55-9d50-0a4e8b1f7a11', displayName: 'Örnek Otopark (İZUM)' };

const spot = {
  id: '0b8f6c3a-0000-4000-8000-000000000001',
  mediaId: 'media-1',
  latitude: 38.4245,
  longitude: 27.1435,
  addressText: 'Örnek sokak',
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  viewerOwnsSpot: false,
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  expiresAt: new Date(Date.now() + 40 * 60_000).toISOString(),
  updatedAt: new Date(Date.now() - 60_000).toISOString(),
} as unknown as PublicSpot;

const list = (...facilities: MunicipalFacility[]) => ({ facilities, roadsidePublished: false });
const never = () => new Promise<never>(() => undefined);
const refused = (code: string) => ({ code, message: 'x', traceId: 't', timestamp: '2026-12-24T09:00:00Z' });
const position = (overrides: Record<string, unknown> = {}) => ({
  status: 'granted',
  canAskAgain: true,
  position: HERE,
  accuracy: 12,
  error: null,
  request: jest.fn(),
  refresh: jest.fn(),
  recheck: jest.fn(),
  ...overrides,
});

/** The map, and over it the page that it opens, as the navigator keeps them. */
function App() {
  const [page, setPage] = useState(false);
  useEffect(() => {
    mockPush.mockImplementation(({ params }: { params: Record<string, string> }) => {
      mockParams.current = params;
      setPage(true);
    });
    mockBack.mockImplementation(() => {
      mockParams.current = {};
      setPage(false);
    });
  }, []);
  return (
    <>
      <MapScreen />
      {page ? <MunicipalFacilityDetailScreen /> : null}
    </>
  );
}

const card = () => screen.queryByRole('button', { name: tr['map.municipal.openDetail'] });
const pageTitle = (name: string) => screen.queryByRole('header', { name });
const answered = () =>
  act(async () => {
    for (let timer = 0; timer < 3; timer += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });

/** Quick actions, "Favori otoparklar", which loads each car park in it. */
async function openPicker() {
  await answered();
  fireEvent.press(screen.getByRole('button', { name: tr['assistant.quickActions.favouriteParking'] }));
  await answered();
}
const row = () => screen.getByRole('button', { name: new RegExp(`^${saved.displayName}`) });
async function chooseSaved() {
  await openPicker();
  fireEvent.press(row());
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSheets.opened = 0;
  mockSpots.current = [];
  mockParams.current = {};
  mockLocation.mockReturnValue(position());
  mockList.mockResolvedValue(list());
  mockRecord.mockReset().mockResolvedValue(saved);
  useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
  useAuthStore.setState({ status: 'authenticated', user: { id: 'user-1', roles: ['USER'] } as never });
});
afterEach(() => {
  act(() => {
    onlineManager.setOnline(true);
    useAssistantDestinationStore.setState({ destination: null });
  });
  useAuthStore.setState({ status: 'anonymous', user: null });
});

/** The choice was dropped when the list of the map left the row out: nothing opened. */
describe('a saved car park chosen in the quick actions of the map', () => {
  it.each([
    ['is far away', () => mockList.mockResolvedValue(list())],
    ['stands there as İZUM’s own record', () => mockList.mockResolvedValue(list(twin))],
    [
      'is hidden by the filters',
      () => {
        mockList.mockResolvedValue(list(saved));
        useMunicipalFilterStore.setState({ occupancy: 'live' });
      },
    ],
    [
      'is hidden with all car parks',
      () => {
        mockList.mockResolvedValue(list(saved));
        useMunicipalFilterStore.setState({ layerEnabled: false });
      },
    ],
    ['has not been listed yet', () => mockList.mockImplementation(never)],
  ])('opens its own page when it %s', async (_why, prepare) => {
    prepare();
    renderWithProviders(<App />);
    await chooseSaved();

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(main)/facilities/[id]', params: { id: saved.id } });
    expect(pageTitle(saved.displayName!)).toBeOnTheScreen();
    await answered();
    expect(card()).toBeNull();
  });

  it('opens its page while the list is still the one of the search before', async () => {
    mockList.mockResolvedValue(list(saved));
    renderWithProviders(<App />);
    await answered();
    mockList.mockImplementation(never);
    act(() => mockMapProps.current.onMoveEnd?.({ lat: 38.6, lng: 27.4, zoom: 14, byGesture: true }));
    act(() => mockSearch.current.onSearchArea?.());
    await chooseSaved();

    expect(pageTitle(saved.displayName!)).toBeOnTheScreen();
    expect(card()).toBeNull();
  });

  it('opens its card where the map shows it, each time it is chosen', async () => {
    mockList.mockResolvedValue(list(twin, saved));
    renderWithProviders(<App />);
    await chooseSaved();
    expect(card()).toBeOnTheScreen();
    expect(screen.getByText(saved.displayName!)).toBeOnTheScreen();
    expect(mockSheets.opened).toBe(1);

    // A card that another sheet hid is still the chosen one: only a new sheet brings it back.
    await chooseSaved();
    expect(mockSheets.opened).toBe(2);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('opens its card in the place of the card of a spot', async () => {
    mockSpots.current = [spot];
    mockList.mockResolvedValue(list(saved));
    renderWithProviders(<App />);
    await answered();
    act(() => mockMapProps.current.onSpotTap?.(spot.id));
    expect(screen.queryByTestId('spot-card')).toBeOnTheScreen();
    await chooseSaved();
    expect(card()).toBeOnTheScreen();
    expect(screen.queryByTestId('spot-card')).toBeNull();
  });

  it('stays at its card when the first exact position arrives', async () => {
    mockList.mockResolvedValue(list(saved));
    mockLocation.mockReturnValue(position({ provisional: true }));
    const view = renderWithProviders(<App />);
    await chooseSaved();
    mockFlyTo.mockClear();

    mockList.mockResolvedValue(list());
    mockLocation.mockReturnValue(position({ position: { lat: 38.5, lng: 27.3 } }));
    view.rerender(<App />);
    await answered();
    expect(mockFlyTo).not.toHaveBeenCalled();
    expect(card()).toBeOnTheScreen();
  });

  it('shows on its page what the picker has loaded, also when the page gets no answer of its own', async () => {
    mockRecord.mockResolvedValueOnce(saved).mockRejectedValue(new ServerError(503, refused('SERVICE_UNAVAILABLE')));
    renderWithProviders(<App />);
    await chooseSaved();
    await answered();

    expect(mockRecord).toHaveBeenCalledTimes(2);
    expect(pageTitle(saved.displayName!)).toBeOnTheScreen();
    expect(screen.getByText(tr['map.municipal.detail.refreshFailed'])).toBeOnTheScreen();
  });

  it('shows the same without a connection', async () => {
    renderWithProviders(<App />);
    await openPicker();
    act(() => onlineManager.setOnline(false));
    fireEvent.press(row());
    await answered();

    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(pageTitle(saved.displayName!)).toBeOnTheScreen();
    expect(screen.getByLabelText('Toplam kapasite: 80')).toBeOnTheScreen();
  });

  it('says that it is gone when the server answers so', async () => {
    mockRecord.mockResolvedValueOnce(saved).mockRejectedValue(new NotFoundError(refused('RESOURCE_NOT_FOUND')));
    renderWithProviders(<App />);
    await chooseSaved();
    await answered();
    expect(screen.getByText(tr['map.municipal.detail.notFound'])).toBeOnTheScreen();
  });

  it('takes the card of another car park away as its page opens', async () => {
    mockList.mockResolvedValue(list(twin));
    renderWithProviders(<App />);
    await answered();
    act(() => mockMapProps.current.onMunicipalTap?.(twin.id));
    expect(card()).toBeOnTheScreen();
    await chooseSaved();
    fireEvent.press(screen.getAllByRole('button', { name: tr['common.back'] })[0]!);
    expect(pageTitle(saved.displayName!)).toBeNull();
    expect(card()).toBeNull();
  });

  it('leads back to the map as it was, also when the list brings the car park later', async () => {
    let answer: (value: unknown) => void = () => undefined;
    mockList.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderWithProviders(<App />);
    await chooseSaved();
    fireEvent.press(screen.getAllByRole('button', { name: tr['common.back'] })[0]!);
    expect(pageTitle(saved.displayName!)).toBeNull();

    await act(async () => answer(list(saved)));
    await answered();
    expect(screen.getByText('1 belediye otoparkı')).toBeOnTheScreen();
    expect(card()).toBeNull();
  });
});

/** Their sheet stands over the lower half of the map and is about its pins. */
it('takes the list away, and the way to it, while recommendations are shown', async () => {
  const recommend = (label: string | null) =>
    act(() =>
      useAssistantDestinationStore.setState({
        destination: label === null ? null : { label, latitude: 38.43, longitude: 27.15, source: 'MAP_PIN' },
      }),
    );
  mockList.mockResolvedValue(list(saved));
  renderWithProviders(<App />);
  await answered();
  const theList = () => screen.queryByTestId('map-list-fallback');
  const entry = () => screen.queryByTestId('map-list-entry');
  fireEvent.press(screen.getByRole('button', { name: tr['map.list.open'] }));
  expect(theList()).toBeOnTheScreen();
  recommend('Örnek meydan');
  expect(theList()).toBeNull();
  recommend(null);
  expect(theList()).toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: tr['map.list.close'] }));

  // Cards that reach down to the button of the list.
  const lay = (testID: string, y: number, height: number) =>
    fireEvent(screen.getByTestId(testID), 'layout', { nativeEvent: { layout: { x: 0, y, width: 300, height } } });
  lay('map-locate-column', 400, 48);
  lay('map-top-overlay', 8, 400);
  expect(entry()).toBeOnTheScreen();
  recommend('Örnek meydan');
  expect(entry()).toBeNull();
});
