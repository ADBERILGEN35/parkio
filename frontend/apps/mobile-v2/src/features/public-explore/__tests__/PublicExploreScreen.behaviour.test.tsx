import { act, fireEvent, screen } from '@testing-library/react-native';
import { DEFAULT_MAP_CENTER, LOCATED_ZOOM, type LatLng } from '@parkio/geo';
import type { GeocodeResult, PublicExploreDiscovery, PublicExploreFacility } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockUseQuery = jest.fn();
const mockMap = {
  setSpots: jest.fn(),
  setMunicipalFacilities: jest.fn(),
  setSelectedMunicipal: jest.fn(),
  setUserLocation: jest.fn(),
  setDestinationMarker: jest.fn(),
  flyTo: jest.fn(),
  fitBounds: jest.fn(),
};
let mockMapProps: { onReady?: () => void } = {};
let mockOverlayProps: { onPickPlace?: (place: GeocodeResult) => void } = {};
let mockLocation: Record<string, unknown> = {};

jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual('@tanstack/react-query');
  return { ...actual, useQuery: (...args: unknown[]) => mockUseQuery(...args) };
});

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  useIsFocused: () => true,
  useFocusEffect: jest.fn(),
}));

jest.mock('@/features/map/hooks', () => ({
  useLocation: () => mockLocation,
}));

jest.mock('@/features/map/MapSurface', () => {
  const { forwardRef, useImperativeHandle } = require('react');
  const { View } = require('react-native');
  return {
    MapSurface: forwardRef(function MapSurfaceStub(
      props: { onReady?: () => void },
      ref: unknown,
    ) {
      mockMapProps = props;
      useImperativeHandle(ref, () => mockMap);
      return <View testID="map-surface" />;
    }),
  };
});

jest.mock('@/features/public-explore/PublicMapSearchOverlay', () => ({
  PublicMapSearchOverlay: (props: { onPickPlace?: (place: GeocodeResult) => void }) => {
    mockOverlayProps = props;
    return null;
  },
}));

jest.mock('@/features/map/MunicipalFacilitySheet', () => ({ MunicipalFacilitySheet: () => null }));
jest.mock('@/features/auth/AuthGate', () => ({ AuthGate: () => null }));

import { PublicExploreScreen } from '../PublicExploreScreen';

const HOME: LatLng = { lat: 38.4592, lng: 27.1153 };

const facility: PublicExploreFacility = {
  id: 'pub-1',
  displayName: 'Sentetik Otopark',
  operatorName: null,
  facilityType: 'OFF_STREET',
  addressText: null,
  latitude: 38.46,
  longitude: 27.12,
  capacityTotal: 80,
  availableSpaces: 5,
  availabilityFreshness: 'UNAVAILABLE',
  dataUpdatedAt: null,
  sourceLabel: 'Synthetic',
  attribution: 'Synthetic',
};

const farPlace: GeocodeResult = {
  id: 'place-1',
  primary: 'Uzak Köy',
  secondary: 'Sentetik İl',
  lat: 40.1,
  lng: 29.5,
} as GeocodeResult;

function answer(facilities: PublicExploreFacility[], extra: Record<string, unknown> = {}) {
  const data: PublicExploreDiscovery = {
    facilities,
    municipalTotalInScope: facilities.length,
    municipalHiddenCount: 0,
    communitySpotCountInScope: null,
  };
  return {
    data,
    error: null,
    isError: false,
    isSuccess: true,
    isFetching: false,
    isPlaceholderData: false,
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
    position: HOME,
    accuracy: 10,
    fixedAt: Date.now(),
    error: null,
    request: jest.fn(async () => HOME),
    refresh: jest.fn(async () => HOME),
    ...overrides,
  };
}

function lastQueryOrigin() {
  const options = mockUseQuery.mock.calls.at(-1)?.[0] as { queryKey: unknown[] };
  return JSON.stringify(options.queryKey);
}

describe('PublicExploreScreen map behaviour', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMapProps = {};
    mockOverlayProps = {};
    mockLocation = location();
    mockUseQuery.mockReturnValue(answer([facility]));
  });

  it('sends markers, the user dot and the destination again after the map document reloads', () => {
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    act(() => mockOverlayProps.onPickPlace?.({ ...farPlace, lat: 38.47, lng: 27.13 }));
    expect(mockMap.setMunicipalFacilities).toHaveBeenCalled();
    expect(mockMap.fitBounds).toHaveBeenCalled();

    jest.clearAllMocks();
    // Theme change or the retry of the error overlay: a new, empty document reports ready.
    act(() => mockMapProps.onReady?.());

    expect(mockMap.setMunicipalFacilities).toHaveBeenCalledWith([
      expect.objectContaining({ id: facility.id }),
    ]);
    expect(mockMap.setUserLocation).toHaveBeenCalledWith(HOME, { approximate: false });
    expect(mockMap.setDestinationMarker).toHaveBeenCalledWith(
      expect.objectContaining({ lat: 38.47, lng: 27.13 }),
    );
    expect(mockMap.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('moves the camera to a picked place that has no facilities nearby', () => {
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    mockMap.flyTo.mockClear();

    mockUseQuery.mockReturnValue(answer([]));
    act(() => mockOverlayProps.onPickPlace?.(farPlace));

    expect(mockMap.flyTo).toHaveBeenCalledWith(
      expect.objectContaining({ lat: farPlace.lat, lng: farPlace.lng, zoom: LOCATED_ZOOM }),
    );
  });

  it('waits for the answer of the new place before deciding it is empty', () => {
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    mockMap.flyTo.mockClear();

    // The previous area's facilities are still shown while the new request runs.
    mockUseQuery.mockReturnValue(answer([facility], { isPlaceholderData: true, isFetching: true }));
    act(() => mockOverlayProps.onPickPlace?.(farPlace));

    expect(mockMap.flyTo).not.toHaveBeenCalled();
  });

  it('keeps a working location origin when locating again fails', async () => {
    // The first fix arrives after the first render and becomes the origin.
    mockLocation = location({ position: null });
    const view = renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    mockLocation = location();
    view.rerender(<PublicExploreScreen />);
    const originBefore = lastQueryOrigin();
    expect(originBefore).toContain(String(HOME.lat));
    mockMap.flyTo.mockClear();

    mockLocation = location({
      error: 'unavailable',
      request: jest.fn(async () => null),
      refresh: jest.fn(async () => null),
    });
    view.rerender(<PublicExploreScreen />);
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Konumuma git'));
    });

    expect(lastQueryOrigin()).toBe(originBefore);
    expect(mockMap.flyTo).not.toHaveBeenCalledWith(
      expect.objectContaining({ lat: DEFAULT_MAP_CENTER.lat, lng: DEFAULT_MAP_CENTER.lng }),
    );
    expect(screen.getByText('Konumunuz alınamadı. Bir yer arayarak devam edebilirsiniz.')).toBeTruthy();
  });

  it('stops saying "near you" once the only fix is old', () => {
    mockLocation = location({ position: null });
    const view = renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    mockLocation = location();
    view.rerender(<PublicExploreScreen />);
    expect(screen.getByText('Konumunuza yakın 1 belediye otoparkı')).toBeTruthy();

    // Background re-reads failed: the shown position is from 11 minutes ago.
    mockLocation = location({ fixedAt: Date.now() - 11 * 60_000 });
    view.rerender(<PublicExploreScreen />);
    expect(screen.queryByText('Konumunuza yakın 1 belediye otoparkı')).toBeNull();
    expect(screen.getByText('Bu bölgede 1 belediye otoparkı')).toBeTruthy();
  });

  it('does not claim the İzmir area is shown while a destination elsewhere is chosen', () => {
    mockLocation = location({ status: 'denied', canAskAgain: true, position: null });
    renderWithProviders(<PublicExploreScreen />);
    expect(screen.getByText('Konum kapalı — İzmir civarı gösteriliyor')).toBeTruthy();

    act(() => mockOverlayProps.onPickPlace?.(farPlace));

    expect(screen.queryByText('Konum kapalı — İzmir civarı gösteriliyor')).toBeNull();
  });

  it('offers the settings when the location permission can no longer be asked for', () => {
    mockLocation = location({ status: 'denied', canAskAgain: false, position: null });
    renderWithProviders(<PublicExploreScreen />);

    expect(screen.getByText('Ayarları aç')).toBeTruthy();
  });
});
