import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { DEFAULT_MAP_CENTER, type LatLng } from '@parkio/geo';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockNearbySpots = jest.fn();
const mockNearbyMunicipal = jest.fn();
const mockFlyTo = jest.fn();
const mockRefresh = jest.fn(async (): Promise<LatLng | null> => null);
const mockPosition: { current: LatLng } = { current: { lat: 0, lng: 0 } };
const mockMapProps: { current: Record<string, (value?: unknown) => void> } = { current: {} };
const mockOverlayProps: { current: Record<string, unknown> } = { current: {} };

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
  useLocalSearchParams: () => ({}),
  useNavigation: () => ({ setParams: jest.fn() }),
  useFocusEffect: jest.fn(),
}));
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
// The assistant's list is the only sheet that is not replaced below, and it stays closed here.
jest.mock('@gorhom/bottom-sheet', () => ({
  __esModule: true,
  default: () => null,
  BottomSheetFlatList: () => null,
}));
jest.mock('@/features/map/MapSearchOverlay', () => ({
  MapSearchOverlay: (props: Record<string, unknown>) => {
    mockOverlayProps.current = props;
    return null;
  },
}));
jest.mock('@/features/map/SpotSheet', () => ({ SpotSheet: () => null }));
jest.mock('@/features/map/MunicipalFacilitySheet', () => ({ MunicipalFacilitySheet: () => null }));
jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({
    status: 'granted',
    canAskAgain: true,
    position: mockPosition.current,
    accuracy: 12,
    error: null,
    request: jest.fn(async () => null),
    refresh: () => mockRefresh(),
  }),
  useAccessPolicy: () => ({ data: null }),
  useNearbySpots: (...args: unknown[]) => mockNearbySpots(...args),
  useNearbyMunicipalFacilities: (...args: unknown[]) => mockNearbyMunicipal(...args),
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

import MapScreen from '../../../../app/(main)/(tabs)/map';

const ANKARA = { lat: 39.9334, lng: 32.8597 };
const BORNOVA = { lat: 38.4622, lng: 27.2163 };
const EMPTY = 'Bu bölgede henüz güncel boş yer bildirimi yok.';
const CITIES = 'Otopark bilgileri şimdilik İzmir ve İstanbul için var.';

const answer = (overrides: Record<string, unknown> = {}) => ({
  data: [],
  isSuccess: true,
  isError: false,
  isFetching: false,
  isPlaceholderData: false,
  fetchStatus: 'idle',
  error: null,
  refetch: jest.fn(),
  dataUpdatedAt: Date.now(),
  ...overrides,
});
const button = (name: string) => screen.queryByRole('button', { name });
/** Centre and radius of the last search in one layer. */
const lastSearch = (layer: jest.Mock) => layer.mock.lastCall?.slice(0, 2);

/** PG-7: an empty map offered nothing but sharing, and never said where the app has data. */
describe('MapScreen where a search finds nothing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockNearbySpots.mockReturnValue(answer());
    mockNearbyMunicipal.mockReturnValue(answer());
  });

  it('names the covered cities far from them, and leads to İzmir', () => {
    mockPosition.current = ANKARA;
    renderWithProviders(<MapScreen />);
    expect(screen.getByText(EMPTY)).toBeOnTheScreen();
    expect(screen.getByText(CITIES)).toBeOnTheScreen();
    expect(button('Daha geniş ara (5 km)')).toBeOnTheScreen();
    expect(button('Park yeri paylaş')).toBeOnTheScreen();

    act(() => (mockOverlayProps.current.onPickPlace as (place: object) => void)({ ...ANKARA, primary: 'Kızılay' }));
    fireEvent.press(screen.getByRole('button', { name: "İzmir'i göster" }));
    expect(mockFlyTo).toHaveBeenLastCalledWith(expect.objectContaining(DEFAULT_MAP_CENTER));
    expect(lastSearch(mockNearbySpots)).toEqual([DEFAULT_MAP_CENTER, 1000]);
    expect(lastSearch(mockNearbyMunicipal)).toEqual([DEFAULT_MAP_CENTER, 1500]);
    expect(mockOverlayProps.current.selectedPlace).toBeNull();
    expect(screen.queryByText(CITIES)).toBeNull();
    expect(button("İzmir'i göster")).toBeNull();
  });

  it('searches 5 km around the same place with one press, until the next search', () => {
    mockPosition.current = BORNOVA;
    const view = renderWithProviders(<MapScreen />);
    expect(screen.queryByText(CITIES)).toBeNull();
    expect(lastSearch(mockNearbySpots)).toEqual([BORNOVA, 1000]);

    mockNearbySpots.mockReturnValue(answer({ isPlaceholderData: true, isFetching: true }));
    fireEvent.press(screen.getByRole('button', { name: 'Daha geniş ara (5 km)' }));
    expect(lastSearch(mockNearbySpots)).toEqual([BORNOVA, 5000]);
    expect(lastSearch(mockNearbyMunicipal)).toEqual([BORNOVA, 5000]);
    // The camera shows the circle that is searched, and the chip of the search names it.
    expect(mockFlyTo.mock.lastCall?.[0]).toMatchObject(BORNOVA);
    expect(mockFlyTo.mock.lastCall?.[0].zoom).toBeLessThan(12);
    expect(mockOverlayProps.current.radiusChip).toBe('5 km');
    expect(button('Daha geniş ara (5 km)')).toBeDisabled();

    mockNearbySpots.mockReturnValue(answer());
    view.rerender(<MapScreen />);
    expect(screen.getByText('5 km içinde de güncel boş yer bildirimi yok.')).toBeOnTheScreen();
    expect(button('Daha geniş ara (5 km)')).toBeNull();
    expect(button('Park yeri paylaş')).toBeOnTheScreen();

    act(() => mockMapProps.current.onMoveEnd?.({ lat: 38.5, lng: 27.2, zoom: 15 }));
    act(() => (mockOverlayProps.current.onSearchArea as () => void)());
    expect(lastSearch(mockNearbySpots)).toEqual([{ lat: 38.5, lng: 27.2 }, 1000]);
    expect(screen.getByText(EMPTY)).toBeOnTheScreen();
    expect(button('Daha geniş ara (5 km)')).toBeOnTheScreen();
  });

  const CHOICES: [string, string, [LatLng, number]][] = [
    ['the wider search', 'Daha geniş ara (5 km)', [ANKARA, 5000]],
    ['the covered city', "İzmir'i göster", [DEFAULT_MAP_CENTER, 1000]],
  ];

  // "My location" that found none still waits for a position; the place that the driver asks for comes first.
  it.each(CHOICES)('stays with %s when that position arrives later', async (_name, press, search) => {
    mockPosition.current = ANKARA;
    const view = renderWithProviders(<MapScreen />);
    await act(async () => (mockOverlayProps.current.onLocate as () => Promise<void>)());
    fireEvent.press(screen.getByRole('button', { name: press }));
    mockFlyTo.mockClear();

    mockPosition.current = BORNOVA;
    view.rerender(<MapScreen />);
    expect(lastSearch(mockNearbySpots)).toEqual(search);
    expect(mockFlyTo).not.toHaveBeenCalled();
  });

  it.each(CHOICES)('stays with %s when a position that was asked for before arrives', async (_name, press, search) => {
    let deliver: (position: LatLng) => void = () => undefined;
    mockRefresh.mockReturnValueOnce(new Promise((resolve) => { deliver = resolve; }));
    mockPosition.current = ANKARA;
    renderWithProviders(<MapScreen />);
    act(() => void (mockOverlayProps.current.onLocate as () => Promise<void>)());
    fireEvent.press(screen.getByRole('button', { name: press }));
    mockFlyTo.mockClear();

    await act(async () => deliver(BORNOVA));
    expect(lastSearch(mockNearbySpots)).toEqual(search);
    expect(mockFlyTo).not.toHaveBeenCalled();
  });

  it('keeps the locate button above the sheet, however high its text makes it', () => {
    mockPosition.current = ANKARA;
    renderWithProviders(<MapScreen />);
    fireEvent(screen.getByTestId('map-area-status-sheet'), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 336, height: 240 } },
    });
    const { bottom } = StyleSheet.flatten(screen.getByTestId('map-locate-column').props.style);
    // The sheet stands 42 above the lower edge with this window's inset of 34.
    expect(bottom).toBeGreaterThanOrEqual(42 + 240);
  });
});
