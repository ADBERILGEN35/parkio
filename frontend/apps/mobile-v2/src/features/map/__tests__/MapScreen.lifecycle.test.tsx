import type { MunicipalFacility, PublicSpot } from '@parkio/types';
import React from 'react';
import { BackHandler } from 'react-native';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockNearbyMunicipal = jest.fn();
const mockNearbySpots = jest.fn();
const mockLocation = jest.fn();
const mockPolicy = jest.fn();
const mockMap = {
  flyTo: jest.fn(),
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
};
const mockMapProps: { current: Record<string, unknown> } = { current: {} };
const mockOverlayProps: { current: Record<string, unknown> } = { current: {} };
const mockSheetMounts = { current: 0 };
const mockSheetSnap = jest.fn();
/** What the route asks for, and the running parking record. */
const mockParams: { current: Record<string, string | undefined> } = { current: {} };
const mockSetParams = jest.fn();
const mockParkedCar: { current: Record<string, unknown> | null } = { current: null };
// The focus effects of the screen, run by the tests to leave and re-enter the map.
const mockFocusEffects: { current: Array<() => void | (() => void)> } = { current: [] };

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: true, smartParkingAssistant: false },
  },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => mockParams.current,
  useNavigation: () => ({ setParams: mockSetParams }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    mockFocusEffects.current.push(effect);
  },
}));

jest.mock('@gorhom/bottom-sheet', () => {
  const ReactLocal = require('react');
  const ReactNative = require('react-native');
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(({ children }: { children: React.ReactNode }, ref: unknown) => {
      ReactLocal.useImperativeHandle(ref, () => ({ snapToIndex: mockSheetSnap }));
      ReactLocal.useEffect(() => {
        mockSheetMounts.current += 1;
      }, []);
      return <ReactNative.View testID="bottom-sheet">{children}</ReactNative.View>;
    }),
    BottomSheetView: ({ children }: { children: React.ReactNode }) => (
      <ReactNative.View>{children}</ReactNative.View>
    ),
    BottomSheetScrollView: ({ children }: { children: React.ReactNode }) => (
      <ReactNative.View>{children}</ReactNative.View>
    ),
  };
});

jest.mock('@/features/map/MapSurface', () => {
  const ReactLocal = require('react');
  const ReactNative = require('react-native');
  return {
    MapSurface: ReactLocal.forwardRef((props: Record<string, unknown>, ref: React.Ref<unknown>) => {
      mockMapProps.current = props;
      ReactLocal.useImperativeHandle(ref, () => mockMap);
      return <ReactNative.View testID="map-surface" />;
    }),
  };
});

jest.mock('@/features/map/MapSearchOverlay', () => ({
  MapSearchOverlay: (props: Record<string, unknown>) => {
    mockOverlayProps.current = props;
    return null;
  },
}));

jest.mock('@/features/map/hooks', () => ({
  useLocation: () => mockLocation(),
  useAccessPolicy: () => mockPolicy(),
  useNearbySpots: (...args: unknown[]) => mockNearbySpots(...args),
  useNearbyMunicipalFacilities: (...args: unknown[]) => mockNearbyMunicipal(...args),
}));

jest.mock('@/features/spots/useSpotPhoto', () => ({ useSpotPhoto: () => ({ data: null }) }));
jest.mock('@/features/spots/SpotActions', () => ({ SpotActions: () => null }));

jest.mock('@/features/smart-return/useSmartReturn', () => ({
  useSmartReturn: () => ({ data: null }),
  useSmartReturnMutations: () => ({
    leftByCar: { isPending: false, mutate: jest.fn() },
    notByCar: { isPending: false, mutate: jest.fn() },
  }),
  todayAt: jest.fn(),
  todayKey: () => '2026-08-06',
}));

jest.mock('@/features/smart-return/MorningPromptModal', () => ({ MorningPromptModal: () => null }));
jest.mock('@/features/parking/ActiveParkingSessionBanner', () => ({
  ActiveParkingSessionBanner: () => null,
}));
jest.mock('@/features/parking/useActiveParkingSession', () => ({
  useActiveParkingSession: () => ({
    data: mockParkedCar.current,
    isPending: false,
    isError: false,
    isSuccess: true,
  }),
}));
jest.mock('@/features/parking/ParkHereStartControl', () => ({ ParkHereStartControl: () => null }));
jest.mock('@/features/share/shareSheetStore', () => ({
  useShareSheetStore: (selector: (s: { open: () => void }) => unknown) => selector({ open: jest.fn() }),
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
const HERE = { lat: 38.4237, lng: 27.1428 };
const DETAIL_LABEL = 'Detayları gör';

const liveFacility: MunicipalFacility = {
  id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
  displayName: 'Sentetik Otopark',
  operatorName: null,
  facilityType: 'OFF_STREET',
  addressText: null,
  latitude: 38.4239,
  longitude: 27.1431,
  capacityTotal: 100,
  availableSpaces: 45,
  occupiedSpaces: 55,
  freshness: 'LIVE',
  attribution: 'Synthetic',
  sourceLabel: 'Synthetic',
  lastUpdatedAt: OBSERVED_AT,
  contributingSourceKeys: ['synthetic'],
  selectedFieldProvenanceSummary: null,
  registryConfidenceOrReviewStatus: null,
  availabilitySource: 'synthetic',
  availabilityFreshness: 'LIVE',
  availabilityObservationTimestamp: OBSERVED_AT,
  accessClassification: 'PUBLIC',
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
  createdAt: OBSERVED_AT,
  updatedAt: OBSERVED_AT,
};

function settled<T>(data: T, extra: Record<string, unknown> = {}) {
  return {
    data,
    isSuccess: true,
    isError: false,
    isFetching: false,
    isPending: false,
    isPlaceholderData: false,
    fetchStatus: 'idle',
    error: null,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
    ...extra,
  };
}

function location(overrides: Record<string, unknown> = {}) {
  return {
    status: 'granted',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position: HERE,
    accuracy: 12,
    error: null,
    approximate: false,
    request: jest.fn(async () => HERE),
    refresh: jest.fn(async () => HERE),
    recheck: jest.fn(),
    ...overrides,
  };
}

const POLICY = {
  data: { currentLevel: 1, searchRadiusMeters: 300, resultLimit: 3, dailyViewLimit: 40 },
  isPending: false,
  isError: false,
};

/** Runs the screen's focus effects as a navigator would: focus, then blur through the cleanups. */
function focusScreen(): Array<() => void> {
  const cleanups: Array<() => void> = [];
  act(() => {
    for (const effect of new Set(mockFocusEffects.current.splice(0))) {
      const cleanup = effect();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
  });
  return cleanups;
}

function blurScreen(cleanups: Array<() => void>) {
  act(() => {
    for (const cleanup of cleanups) cleanup();
  });
}

function lastActivity(mock: jest.Mock): unknown {
  return mock.mock.calls.at(-1)?.[3];
}

describe('MapScreen while the map tab is not on screen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFocusEffects.current = [];
    mockLocation.mockReturnValue(location());
    mockPolicy.mockReturnValue(POLICY);
    mockNearbySpots.mockReturnValue(settled([spot]));
    mockNearbyMunicipal.mockReturnValue(settled([liveFacility]));
    useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'demo@parkio.test', displayName: 'Demo', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('stops polling and marker pushes on another tab, and refreshes on return', async () => {
    jest.useFakeTimers({ now: OBSERVED_MS });
    renderWithProviders(<MapScreen />);
    const cleanups = focusScreen();
    await waitFor(() => expect(mockMap.setMunicipalFacilities).toHaveBeenCalled());
    expect(lastActivity(mockNearbySpots)).toEqual({ active: true });

    blurScreen(cleanups);
    expect(lastActivity(mockNearbySpots)).toEqual({ active: false });
    expect(lastActivity(mockNearbyMunicipal)).toEqual({ active: false });
    mockMap.setMunicipalFacilities.mockClear();
    mockMap.setSpots.mockClear();

    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000);
    });
    expect(mockMap.setMunicipalFacilities).not.toHaveBeenCalled();
    expect(mockMap.setSpots).not.toHaveBeenCalled();

    const location = mockLocation();
    focusScreen();
    expect(lastActivity(mockNearbySpots)).toEqual({ active: true });
    expect(mockMap.setMunicipalFacilities).toHaveBeenCalledTimes(1);
    expect(location.recheck).toHaveBeenCalled();
  });

  // MM-6: a phone in its holder while the driver drives.
  it('reads the position again while the map stays open, not behind another tab', async () => {
    jest.useFakeTimers({ now: OBSERVED_MS });
    const recheck = jest.fn();
    mockLocation.mockReturnValue(location({ recheck, fixedAt: OBSERVED_MS }));
    renderWithProviders(<MapScreen />);
    const cleanups = focusScreen();
    recheck.mockClear();

    await act(async () => jest.advanceTimersByTime(60_000));
    expect(recheck).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(recheck).toHaveBeenCalled();

    blurScreen(cleanups);
    recheck.mockClear();
    await act(async () => jest.advanceTimersByTime(5 * 60_000));
    expect(recheck).not.toHaveBeenCalled();
  });

  it('draws no exact dot for an old position and measures from the centre of the search', async () => {
    jest.useFakeTimers({ now: OBSERVED_MS });
    mockLocation.mockReturnValue(location({ fixedAt: OBSERVED_MS }));
    renderWithProviders(<MapScreen />);
    await waitFor(() =>
      expect(mockMap.setUserLocation).toHaveBeenLastCalledWith(HERE, { approximate: false }),
    );

    await act(async () => jest.advanceTimersByTime(11 * 60_000));
    expect(mockMap.setUserLocation).toHaveBeenLastCalledWith(null, { approximate: false });
  });

  it('keeps aging municipal occupancy shown from an earlier answer while a new one is paused', async () => {
    jest.useFakeTimers({ now: OBSERVED_MS + 60_000 });
    mockNearbyMunicipal.mockReturnValue(settled([liveFacility], { dataUpdatedAt: OBSERVED_MS + 60_000 }));
    const view = renderWithProviders(<MapScreen />);
    await waitFor(() =>
      expect(mockMap.setMunicipalFacilities.mock.calls.at(-1)?.[0][0]?.occupancyKind).toBe('live'),
    );

    // Offline: a new search centre gives a new key; the earlier facilities stay as placeholder data.
    mockNearbyMunicipal.mockReturnValue(
      settled([liveFacility], {
        isPlaceholderData: true,
        isSuccess: true,
        fetchStatus: 'paused',
        dataUpdatedAt: 0,
      }),
    );
    view.rerender(<MapScreen />);
    await act(async () => {
      jest.advanceTimersByTime(16 * 60_000);
    });

    expect(mockMap.setMunicipalFacilities.mock.calls.at(-1)?.[0][0]?.occupancyKind).toBe('stale_live');
  });
});

describe('MapScreen location quality and selection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFocusEffects.current = [];
    mockLocation.mockReturnValue(location());
    mockPolicy.mockReturnValue(POLICY);
    mockNearbySpots.mockReturnValue(settled([spot]));
    mockNearbyMunicipal.mockReturnValue(settled([]));
    useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
  });

  it('says an approximate location is approximate and offers to search the area', async () => {
    mockLocation.mockReturnValue(location({ approximate: true, accuracy: 1500 }));
    renderWithProviders(<MapScreen />);

    await waitFor(() =>
      expect(
        screen.getByText(
          'Konumunuz yalnızca yaklaşık olarak biliniyor. Yakındaki park yerleri eksik görünebilir; haritayı kaydırıp bu bölgede arayabilirsiniz.',
        ),
      ).toBeTruthy(),
    );
    expect(mockOverlayProps.current.showSearchArea).toBe(true);
    expect(mockMap.setUserLocation).toHaveBeenLastCalledWith(HERE, { approximate: true });
  });

  it('searches community spots without waiting for the level', () => {
    mockPolicy.mockReturnValue({ data: undefined, isPending: true, isError: false });
    renderWithProviders(<MapScreen />);

    expect(mockNearbySpots.mock.calls.at(-1)?.slice(0, 3)).toEqual([HERE, 1000, 10]);
  });

  it.each([
    ['sheet of a spot', () => act(() => (mockMapProps.current.onSpotTap as (id: string) => void)(spot.id))],
    ['list', () => fireEvent.press(screen.getByRole('button', { name: 'Liste' }))],
  ])('leaves Android Back to the screen on top while the map is not focused, with the %s open', async (_what, open) => {
    const active = new Set<() => boolean | null | undefined>();
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      active.add(handler);
      return { remove: () => active.delete(handler) };
    });
    renderWithProviders(<MapScreen />);
    const cleanups = focusScreen();
    open();
    await waitFor(() => expect(active.size).toBe(1));

    // Another tab: it stays mounted behind that, but Back is not taken.
    blurScreen(cleanups);
    expect(active.size).toBe(0);

    focusScreen();
    expect(active.size).toBe(1);
    jest.restoreAllMocks();
  });

  it('closes the spot sheet when its detail screen opens', async () => {
    renderWithProviders(<MapScreen />);
    act(() => (mockMapProps.current.onSpotTap as (id: string) => void)(spot.id));
    await waitFor(() => expect(mockMap.setSelected).toHaveBeenLastCalledWith(spot.id));

    fireEvent.press(screen.getByText(DETAIL_LABEL));

    await waitFor(() => expect(mockMap.setSelected).toHaveBeenLastCalledWith(null));
  });

  it('puts the located view back when the renderer died before the first boot', async () => {
    renderWithProviders(<MapScreen />);
    // The one-time "located" move was queued for a document that died; the new one drops it.
    await waitFor(() => expect(mockMap.flyTo).toHaveBeenCalledWith(expect.objectContaining(HERE)));
    expect(mockMap.jumpTo).not.toHaveBeenCalled();

    act(() => (mockMapProps.current.onReady as () => void)());

    // Under the search box and cards: status bar 47, gap 8, overlay 0 before layout, margin 16.
    expect(mockMap.jumpTo).toHaveBeenLastCalledWith({
      ...HERE,
      zoom: 15,
      silent: true,
      padding: { top: 47 + 8 + 16, bottom: 0 },
    });
  });

  it('tells the place search where the map stands', () => {
    renderWithProviders(<MapScreen />);
    act(() => (mockMapProps.current.onReady as () => void)());
    act(() =>
      (mockMapProps.current.onMoveEnd as (event: unknown) => void)({ lat: 41.01, lng: 28.97, zoom: 14, byGesture: true }),
    );
    expect(mockOverlayProps.current.near).toEqual({ lat: 41.01, lng: 28.97 });
  });

  it('puts the last view back when a booted map that the user moved restarts', () => {
    renderWithProviders(<MapScreen />);
    act(() => (mockMapProps.current.onReady as () => void)());
    const moved = { lat: 38.47, lng: 27.2, zoom: 12.5 };
    act(() =>
      (mockMapProps.current.onMoveEnd as (event: unknown) => void)({ ...moved, byGesture: true }),
    );
    mockMap.jumpTo.mockClear();

    // The renderer died: a new document boots at the default view.
    act(() => (mockMapProps.current.onReady as () => void)());

    expect(mockMap.jumpTo).toHaveBeenCalledTimes(1);
    expect(mockMap.jumpTo).toHaveBeenLastCalledWith({ ...moved, silent: true });
  });

  // MM-14: the next answer can be half a minute away, and does not come without a network.
  it('drops a spot whose time ran out since the answer', async () => {
    jest.useFakeTimers({ now: OBSERVED_MS });
    const ending = { ...spot, status: 'ACTIVE', expiresAt: new Date(OBSERVED_MS + 40_000).toISOString() };
    mockNearbySpots.mockReturnValue(settled([ending], { dataUpdatedAt: OBSERVED_MS }));
    renderWithProviders(<MapScreen />);
    focusScreen();
    const pins = () => (mockMap.setSpots.mock.calls.at(-1)?.[0] as { id: string }[]).map(({ id }) => id);
    expect(pins()).toEqual([spot.id]);
    await act(async () => {
      jest.advanceTimersByTime(61_000);
    });
    expect(pins()).toEqual([]);
    jest.useRealTimers();
  });

  it('closes a selection whose spot left the results and does not reopen it later', async () => {
    const view = renderWithProviders(<MapScreen />);
    act(() => (mockMapProps.current.onSpotTap as (id: string) => void)(spot.id));
    await waitFor(() => expect(mockMap.setSelected).toHaveBeenLastCalledWith(spot.id));

    // "Search this area" elsewhere: the spot is not in the new answer.
    mockNearbySpots.mockReturnValue(settled([]));
    act(() => (mockOverlayProps.current.onSearchArea as () => void)());
    view.rerender(<MapScreen />);
    await waitFor(() => expect(mockMap.setSelected).toHaveBeenLastCalledWith(null));

    // Back near the spot: its sheet does not open by itself.
    mockNearbySpots.mockReturnValue(settled([spot]));
    view.rerender(<MapScreen />);
    expect(mockMap.setSelected).toHaveBeenLastCalledWith(null);
  });

  it('closes a selected spot that is gone from a settled answer for the same area', async () => {
    const view = renderWithProviders(<MapScreen />);
    act(() => (mockMapProps.current.onSpotTap as (id: string) => void)(spot.id));
    await waitFor(() => expect(mockMap.setSelected).toHaveBeenLastCalledWith(spot.id));

    mockNearbySpots.mockReturnValue(settled([]));
    view.rerender(<MapScreen />);
    await waitFor(() => expect(mockMap.setSelected).toHaveBeenLastCalledWith(null));

    mockNearbySpots.mockReturnValue(settled([spot]));
    view.rerender(<MapScreen />);
    expect(mockMap.setSelected).toHaveBeenLastCalledWith(null);
  });
});

describe('MapScreen spot sheet', () => {
  const otherSpot: PublicSpot = { ...spot, id: '0b8f6c3a-0000-4000-8000-000000000020', latitude: 38.4245 };
  const tap = (id: string) => act(() => (mockMapProps.current.onSpotTap as (id: string) => void)(id));

  beforeEach(() => {
    jest.clearAllMocks();
    mockFocusEffects.current = [];
    mockSheetMounts.current = 0;
    mockLocation.mockReturnValue(location());
    mockPolicy.mockReturnValue(POLICY);
    mockNearbySpots.mockReturnValue(settled([spot, otherSpot]));
    mockNearbyMunicipal.mockReturnValue(settled([]));
    useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
  });

  it('opens a new sheet for every pin tap, also for the pin that is already selected', () => {
    renderWithProviders(<MapScreen />);
    tap(spot.id);
    expect(mockSheetMounts.current).toBe(1);

    // A sheet hidden without telling the screen (a sheet shown over it) must not swallow taps.
    tap(otherSpot.id);
    expect(mockSheetMounts.current).toBe(2);
    tap(otherSpot.id);
    expect(mockSheetMounts.current).toBe(3);
  });

  it('opens the sheet again when the map tab comes back with a spot selected', () => {
    renderWithProviders(<MapScreen />);
    const cleanups = focusScreen();
    tap(spot.id);
    expect(mockSheetMounts.current).toBe(1);

    blurScreen(cleanups);
    focusScreen();

    expect(mockSheetMounts.current).toBe(2);
    expect(screen.getByText(DETAIL_LABEL)).toBeTruthy();
  });

  it('leaves the sheet where the user dragged it when the spot is refreshed', () => {
    const view = renderWithProviders(<MapScreen />);
    tap(spot.id);
    mockSheetSnap.mockClear();

    mockNearbySpots.mockReturnValue(settled([{ ...spot, status: 'VERIFIED' }, otherSpot]));
    view.rerender(<MapScreen />);

    expect(mockSheetSnap).not.toHaveBeenCalled();
    expect(mockSheetMounts.current).toBe(1);
  });
});

describe('MapScreen chosen place', () => {
  const place = {
    id: 'place-kordon',
    displayName: 'Kordon Subay Orduevi, İzmir',
    primary: 'Kordon Subay Orduevi',
    secondary: 'İzmir',
    lat: 38.44,
    lng: 27.14,
  };
  const pick = () =>
    act(() => (mockOverlayProps.current.onPickPlace as (p: typeof place) => void)(place));

  beforeEach(() => {
    jest.clearAllMocks();
    mockFocusEffects.current = [];
    mockLocation.mockReturnValue(location());
    mockPolicy.mockReturnValue(POLICY);
    mockNearbySpots.mockReturnValue(settled([]));
    mockNearbyMunicipal.mockReturnValue(settled([]));
    useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
  });

  it('keeps a marker and the name of the chosen place until the user clears it', () => {
    renderWithProviders(<MapScreen />);
    pick();

    expect(mockMap.setDestinationMarker).toHaveBeenLastCalledWith({
      lat: place.lat,
      lng: place.lng,
      label: place.primary,
    });
    expect(mockOverlayProps.current.selectedPlace).toEqual(place);

    mockMap.flyTo.mockClear();
    act(() => (mockOverlayProps.current.onClearPlace as () => void)());

    expect(mockMap.setDestinationMarker).toHaveBeenLastCalledWith(null);
    expect(mockOverlayProps.current.selectedPlace).toBeNull();
    expect(mockMap.flyTo).toHaveBeenLastCalledWith(expect.objectContaining(HERE));
  });

  // A sheet hidden without telling the screen must not swallow the choice, as with a pin.
  it('opens a new sheet each time the same car park is searched and chosen', () => {
    mockNearbyMunicipal.mockReturnValue(settled([liveFacility]));
    renderWithProviders(<MapScreen />);
    const pickCarPark = () =>
      act(() =>
        (mockOverlayProps.current.onPickPlace as (p: object) => void)({
          ...place,
          facilityId: liveFacility.id,
        }),
      );
    mockSheetMounts.current = 0;
    pickCarPark();
    expect(mockSheetMounts.current).toBe(1);
    pickCarPark();
    expect(mockSheetMounts.current).toBe(2);
  });

  it('moves to the user once a fix arrives after a locate that found none', async () => {
    mockLocation.mockReturnValue(
      location({ position: null, request: jest.fn(async () => null), refresh: jest.fn(async () => null) }),
    );
    const view = renderWithProviders(<MapScreen />);
    pick();
    await act(async () => {
      await (mockOverlayProps.current.onLocate as () => Promise<void>)();
    });
    mockMap.flyTo.mockClear();

    mockLocation.mockReturnValue(location());
    view.rerender(<MapScreen />);

    expect(mockMap.flyTo).toHaveBeenLastCalledWith(expect.objectContaining(HERE));
    expect(mockNearbySpots.mock.calls.at(-1)?.[0]).toEqual(HERE);
  });

  it('does not take the map back to the user after a failed locate once the user moved it', async () => {
    mockLocation.mockReturnValue(
      location({ position: null, request: jest.fn(async () => null), refresh: jest.fn(async () => null) }),
    );
    const view = renderWithProviders(<MapScreen />);
    await act(async () => {
      await (mockOverlayProps.current.onLocate as () => Promise<void>)();
    });
    const panned = { lat: 38.47, lng: 27.2, zoom: 14 };
    act(() => (mockMapProps.current.onMoveEnd as (event: unknown) => void)({ ...panned, byGesture: true }));
    mockMap.flyTo.mockClear();

    mockLocation.mockReturnValue(location());
    view.rerender(<MapScreen />);

    expect(mockMap.flyTo).not.toHaveBeenCalled();
  });

  it('still moves to the late fix when only the app moved the map after a failed locate', async () => {
    mockLocation.mockReturnValue(
      location({ position: null, request: jest.fn(async () => null), refresh: jest.fn(async () => null) }),
    );
    const view = renderWithProviders(<MapScreen />);
    await act(async () => {
      await (mockOverlayProps.current.onLocate as () => Promise<void>)();
    });
    // The map settles after a move the app made itself; the user did not touch it.
    act(() =>
      (mockMapProps.current.onMoveEnd as (event: unknown) => void)({ lat: 38.47, lng: 27.2, zoom: 14, byGesture: false }),
    );
    mockMap.flyTo.mockClear();

    mockLocation.mockReturnValue(location());
    view.rerender(<MapScreen />);

    expect(mockMap.flyTo).toHaveBeenLastCalledWith(expect.objectContaining(HERE));
  });

  it('stays on the chosen place when the first position arrives later', () => {
    mockLocation.mockReturnValue(location({ position: null }));
    const view = renderWithProviders(<MapScreen />);
    pick();
    mockMap.flyTo.mockClear();

    mockLocation.mockReturnValue(location());
    view.rerender(<MapScreen />);

    expect(mockMap.flyTo).not.toHaveBeenCalled();
    expect(mockNearbySpots.mock.calls.at(-1)?.[0]).toEqual({ lat: place.lat, lng: place.lng });
  });
});

// MB-21: the wait for a position had no sign and no end.
// MB-27: the card of the place left behind stood over the new one until its answer came.
it('says "no places here" only about the area that was answered', () => {
  mockLocation.mockReturnValue(location());
  mockPolicy.mockReturnValue(POLICY);
  mockNearbyMunicipal.mockReturnValue(settled([]));
  mockNearbySpots.mockReturnValue(settled([], { isPlaceholderData: true, isFetching: true }));
  const view = renderWithProviders(<MapScreen />);
  expect(screen.queryByTestId('map-area-status-sheet')).toBeNull();

  mockNearbySpots.mockReturnValue(settled([]));
  view.rerender(<MapScreen />);
  expect(screen.getByTestId('map-area-status-sheet')).toBeOnTheScreen();
});

describe('MapScreen "Konumuma git"', () => {
  const NO_POSITION = 'Konumunuz alınamadı. Haritayı kaydırıp bu bölgede arayabilirsiniz.';
  const ELSEWHERE = { lat: 38.47, lng: 27.2 };
  const never = () => jest.fn(() => new Promise<null>(() => undefined));
  const locateButton = () =>
    within(screen.getByTestId('map-locate-column')).getByLabelText('Konumuma git');
  const wait = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
  const moveMap = (byGesture: boolean) =>
    act(() =>
      (mockMapProps.current.onMoveEnd as (event: unknown) => void)({ ...ELSEWHERE, zoom: 14, byGesture }),
    );
  const pickPlace = () =>
    act(() =>
      (mockOverlayProps.current.onPickPlace as (place: unknown) => void)({
        id: 'place-x',
        displayName: 'Sentetik Yer, İzmir',
        primary: 'Sentetik Yer',
        secondary: 'İzmir',
        ...ELSEWHERE,
      }),
    );
  const lastSearch = () => mockNearbySpots.mock.calls.at(-1)?.[0];

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: OBSERVED_MS });
    mockFocusEffects.current = [];
    mockLocation.mockReturnValue(location());
    mockPolicy.mockReturnValue(POLICY);
    mockNearbySpots.mockReturnValue(settled([spot]));
    mockNearbyMunicipal.mockReturnValue(settled([]));
    useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows that it is looking, and says after ten seconds that no position came', async () => {
    const refresh = never();
    mockLocation.mockReturnValue(location({ refresh }));
    renderWithProviders(<MapScreen />);

    fireEvent.press(locateButton());
    await wait(0);
    expect(locateButton()).toBeBusy();
    expect(screen.queryByText(NO_POSITION)).toBeNull();
    // An impatient second press waits for the same answer.
    fireEvent.press(locateButton());
    expect(refresh).toHaveBeenCalledTimes(1);

    await wait(10_000);
    expect(screen.getByText(NO_POSITION)).toBeOnTheScreen();
    expect(locateButton()).not.toBeBusy();

    // The next try starts without the old notice.
    fireEvent.press(locateButton());
    await wait(0);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(NO_POSITION)).toBeNull();
  });

  it('offers the visible area when the position never comes after the permission was given', async () => {
    mockLocation.mockReturnValue(location({ status: 'unknown', position: null, request: never() }));
    const view = renderWithProviders(<MapScreen />);
    act(() => void (mockOverlayProps.current.onLocate as () => Promise<void>)());
    mockLocation.mockReturnValue(location({ position: null }));
    view.rerender(<MapScreen />);
    expect(mockOverlayProps.current.showSearchArea).toBe(false);

    await wait(10_000);
    expect(screen.getByText(NO_POSITION)).toBeOnTheScreen();
    expect(mockOverlayProps.current.showSearchArea).toBe(true);
  });

  it('leaves the map at a place that was chosen while it was still looking', async () => {
    let deliver: (position: typeof HERE) => void = () => undefined;
    mockLocation.mockReturnValue(
      location({ refresh: jest.fn(() => new Promise((resolve) => { deliver = resolve; })) }),
    );
    renderWithProviders(<MapScreen />);
    fireEvent.press(locateButton());
    pickPlace();
    mockMap.flyTo.mockClear();

    await act(async () => deliver(HERE));
    expect(mockMap.flyTo).not.toHaveBeenCalled();
    expect(lastSearch()).toEqual(ELSEWHERE);
  });

  it.each([
    ['still goes to a position that comes after the notice', false],
    ['stays where the user moved the map after the notice', true],
  ])('%s', async (_name, byGesture) => {
    let deliver: (position: typeof HERE) => void = () => undefined;
    mockLocation.mockReturnValue(
      location({ refresh: jest.fn(() => new Promise((resolve) => { deliver = resolve; })) }),
    );
    renderWithProviders(<MapScreen />);
    fireEvent.press(locateButton());
    await wait(10_000);
    expect(screen.getByText(NO_POSITION)).toBeOnTheScreen();
    moveMap(byGesture);
    mockMap.flyTo.mockClear();

    await act(async () => deliver(HERE));
    expect(mockMap.flyTo).toHaveBeenCalledTimes(byGesture ? 0 : 1);
    expect(screen.queryByText(NO_POSITION)).toBeNull();
  });

  it('searches around the last known position at once, and again when the first fix is elsewhere', () => {
    mockLocation.mockReturnValue(location({ provisional: true }));
    const view = renderWithProviders(<MapScreen />);
    expect(lastSearch()).toEqual(HERE);

    mockLocation.mockReturnValue(location({ position: ELSEWHERE }));
    view.rerender(<MapScreen />);
    expect(lastSearch()).toEqual(ELSEWHERE);
    expect(mockMap.flyTo).toHaveBeenLastCalledWith(expect.objectContaining(ELSEWHERE));
  });

  it.each([
    ['moved the map', () => moveMap(true)],
    ['opened a pin', () => act(() => (mockMapProps.current.onSpotTap as (id: string) => void)(spot.id))],
  ])('does not leave the last known position once the user has %s', (_name, use) => {
    mockLocation.mockReturnValue(location({ provisional: true }));
    const view = renderWithProviders(<MapScreen />);
    use();
    mockMap.flyTo.mockClear();

    mockLocation.mockReturnValue(location({ position: { lat: 38.5, lng: 27.3 } }));
    view.rerender(<MapScreen />);
    expect(mockMap.flyTo).not.toHaveBeenCalled();
    expect(lastSearch()).toEqual(HERE);
  });
});

describe('MapScreen opened from the running record on another tab (D-P18)', () => {
  const CAR = { lat: 38.41, lng: 27.09 };
  const lastSearch = () => mockNearbySpots.mock.calls.at(-1)?.[0];

  beforeEach(() => {
    jest.clearAllMocks();
    mockFocusEffects.current = [];
    mockParams.current = { parkedCar: '1' };
    mockParkedCar.current = { status: 'ACTIVE', latitude: CAR.lat, longitude: CAR.lng };
    mockLocation.mockReturnValue(location({ position: null }));
    mockPolicy.mockReturnValue(POLICY);
    mockNearbySpots.mockReturnValue(settled([spot]));
    mockNearbyMunicipal.mockReturnValue(settled([]));
    useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
  });
  afterEach(() => {
    mockParams.current = {};
    mockParkedCar.current = null;
  });

  it('shows the car, and stays there when the first position of the driver arrives', () => {
    const view = renderWithProviders(<MapScreen />);
    expect(mockMap.flyTo).toHaveBeenLastCalledWith(expect.objectContaining(CAR));
    expect(lastSearch()).toEqual(CAR);
    // Once: coming back to the map later leaves it where the driver has moved it.
    expect(mockSetParams).toHaveBeenCalledWith({ parkedCar: undefined });

    mockParams.current = {};
    mockMap.flyTo.mockClear();
    mockLocation.mockReturnValue(location());
    view.rerender(<MapScreen />);
    expect(mockMap.flyTo).not.toHaveBeenCalled();
  });

  it('moves the map once for one press, also when the record is read again meanwhile', () => {
    const view = renderWithProviders(<MapScreen />);
    mockMap.flyTo.mockClear();
    // The navigator has not changed the route yet.
    mockParkedCar.current = { ...mockParkedCar.current };
    view.rerender(<MapScreen />);
    expect(mockMap.flyTo).not.toHaveBeenCalled();

    mockParams.current = {};
    view.rerender(<MapScreen />);
    mockParams.current = { parkedCar: '1' };
    view.rerender(<MapScreen />);
    expect(mockMap.flyTo).toHaveBeenCalledTimes(1);
  });

  // AY-21: the car is on the map, not in the list.
  it('takes away the list that stands in the place of the map', () => {
    mockParams.current = {};
    const view = renderWithProviders(<MapScreen />);
    fireEvent.press(view.getByRole('button', { name: 'Liste' }));
    expect(view.getByTestId('map-list-fallback')).toBeOnTheScreen();

    mockParams.current = { parkedCar: '1' };
    view.rerender(<MapScreen />);
    expect(view.queryByTestId('map-list-fallback')).not.toBeOnTheScreen();
  });

  it('keeps the places around the driver when the map has them already', () => {
    mockParams.current = {};
    mockLocation.mockReturnValue(location());
    const view = renderWithProviders(<MapScreen />);
    mockParams.current = { parkedCar: '1' };
    view.rerender(<MapScreen />);
    expect(mockMap.flyTo).toHaveBeenLastCalledWith(expect.objectContaining(CAR));
    expect(lastSearch()).toEqual(HERE);
  });

  it('opens as usual when the record has ended meanwhile', () => {
    mockParkedCar.current = null;
    const view = renderWithProviders(<MapScreen />);
    expect(mockMap.flyTo).not.toHaveBeenCalled();
    mockParams.current = {};
    mockLocation.mockReturnValue(location());
    view.rerender(<MapScreen />);
    expect(mockMap.flyTo).toHaveBeenLastCalledWith(expect.objectContaining(HERE));
  });
});

describe('MapScreen framing under the cards', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFocusEffects.current = [];
    mockLocation.mockReturnValue(location());
    mockPolicy.mockReturnValue(POLICY);
    mockNearbySpots.mockReturnValue(settled([]));
    mockNearbyMunicipal.mockReturnValue(settled([]));
    useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
  });

  it('centres the user in the part of the map the cards leave free', async () => {
    renderWithProviders(<MapScreen />);
    // Search, chips, the session card and notices: 400 dp under the status bar (47) and its gap.
    fireEvent(screen.getByTestId('map-top-overlay'), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 400 } },
    });
    mockMap.flyTo.mockClear();

    await act(async () => {
      await (mockOverlayProps.current.onLocate as () => Promise<void>)();
    });

    expect(mockMap.flyTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...HERE, padding: { top: 47 + 8 + 400 + 16, bottom: 0 } }),
    );
  });

  it('frames a picked place without the search panel that closes with the pick', () => {
    renderWithProviders(<MapScreen />);
    // The open panel (300 dp) is still part of the measured overlay when the pick moves the map.
    act(() => (mockOverlayProps.current.onPanelSpaceChange as (space: number) => void)(308));
    fireEvent(screen.getByTestId('map-top-overlay'), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 708 } },
    });
    mockMap.flyTo.mockClear();

    act(() =>
      (mockOverlayProps.current.onPickPlace as (place: unknown) => void)({
        id: 'place-x',
        displayName: 'Sentetik Yer, İzmir',
        primary: 'Sentetik Yer',
        secondary: 'İzmir',
        lat: 38.44,
        lng: 27.14,
      }),
    );

    expect(mockMap.flyTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ padding: { top: 47 + 8 + 400 + 16, bottom: 0 } }),
    );
  });

  it('does not cut the first fly to the user short when the map boots with it queued', () => {
    renderWithProviders(<MapScreen />);
    expect(mockMap.flyTo).toHaveBeenCalledWith(expect.objectContaining(HERE));

    act(() =>
      (mockMapProps.current.onReady as (info: unknown) => void)({ cameraCommandsFlushed: true }),
    );

    expect(mockMap.jumpTo).not.toHaveBeenCalled();
  });
});

describe('MapScreen "search this area"', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFocusEffects.current = [];
    mockLocation.mockReturnValue(location());
    mockPolicy.mockReturnValue(POLICY);
    mockNearbySpots.mockReturnValue(settled([]));
    mockNearbyMunicipal.mockReturnValue(settled([]));
    useMunicipalFilterStore.setState({ ...DEFAULT_MUNICIPAL_MAP_FILTERS, hydrated: true });
  });

  // 0.003° of longitude at this latitude is about 260 m.
  const settle = (zoom: number) =>
    act(() =>
      (mockMapProps.current.onMoveEnd as (event: unknown) => void)({
        lat: HERE.lat,
        lng: HERE.lng + 0.003,
        zoom,
        byGesture: true,
      }),
    );

  it('is offered for a move of 260 m at street zoom', () => {
    renderWithProviders(<MapScreen />);
    settle(16);
    expect(mockOverlayProps.current.showSearchArea).toBe(true);
  });

  it('waits for a move of 15 % of the visible width at city zoom, as the web map does', () => {
    renderWithProviders(<MapScreen />);
    // Zoom 12: the view spans several kilometres, so 260 m is a nudge.
    settle(12);
    expect(mockOverlayProps.current.showSearchArea).toBe(false);
  });
});
