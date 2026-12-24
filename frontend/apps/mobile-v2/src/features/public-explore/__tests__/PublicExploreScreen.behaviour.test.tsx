import { Alert, BackHandler, Linking } from 'react-native';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { DEFAULT_MAP_CENTER, LOCATED_ZOOM, type LatLng } from '@parkio/geo';
import {
  IZELMAN_ROADSIDE_SOURCE_LABEL,
  type GeocodeResult,
  type PublicExploreDiscovery,
  type PublicExploreFacility,
} from '@parkio/types';
import { tr } from '@/i18n/translations';
import { writeJson } from '@/services/jsonStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';

const mockUseQuery = jest.fn();
const mockMap = {
  setSpots: jest.fn(),
  setMunicipalFacilities: jest.fn(),
  setSelectedMunicipal: jest.fn(),
  setUserLocation: jest.fn(),
  setDestinationMarker: jest.fn(),
  flyTo: jest.fn(),
  fitBounds: jest.fn(),
  retry: jest.fn(),
};
let mockMapProps: {
  covered?: boolean;
  onReady?: () => void;
  onError?: (code: string) => void;
  initialCenter?: { lat: number; lng: number };
  initialZoom?: number;
  onMunicipalTap?: (id: string) => void;
  onMoveEnd?: (event: { lat: number; lng: number; zoom: number; byGesture: boolean }) => void;
} = {};
const mockFocusEffects: { current: (() => void | (() => void))[] } = { current: [] };
let mockOverlayProps: {
  onPickPlace?: (place: GeocodeResult) => void;
  onClearDestination?: () => void;
  onLocate?: () => void;
  onSearchActiveChange?: (active: boolean) => void;
  near?: object | null;
} = {};
let mockLocation: Record<string, unknown> = {};
const mockSheetMounts = { current: 0 };

jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual('@tanstack/react-query');
  return { ...actual, useQuery: (...args: unknown[]) => mockUseQuery(...args) };
});

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  useIsFocused: () => true,
  useFocusEffect: (effect: () => void | (() => void)) => {
    mockFocusEffects.current.push(effect);
  },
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

jest.mock('@gorhom/bottom-sheet', () => {
  const ReactLocal = require('react');
  const ReactNative = require('react-native');
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(({ children }: { children: React.ReactNode }, _ref: unknown) => {
      ReactLocal.useEffect(() => {
        mockSheetMounts.current += 1;
      }, []);
      return <ReactNative.View>{children}</ReactNative.View>;
    }),
    BottomSheetScrollView: ({ children }: { children: React.ReactNode }) => (
      <ReactNative.ScrollView>{children}</ReactNative.ScrollView>
    ),
  };
});
jest.mock('@/providers/ToastProvider', () => ({ useToast: () => ({ show: jest.fn() }) }));
jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => undefined) }));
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

function focusScreen(): (() => void)[] {
  const cleanups: (() => void)[] = [];
  act(() => {
    for (const effect of new Set(mockFocusEffects.current.splice(0))) {
      const cleanup = effect();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
  });
  return cleanups;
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
    mockFocusEffects.current = [];
    mockLocation = location();
    mockUseQuery.mockReturnValue(answer([facility]));
  });

  afterEach(() => writeJson('locale', 'tr'));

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

  // DQ-11
  it("names the source of a street on its pin, in the reader's language", async () => {
    await writeJson('locale', 'en');
    const street = { ...facility, facilityType: 'ON_STREET', sourceLabel: 'İZELMAN roadside' } as const;
    mockUseQuery.mockReturnValue(answer([street]));
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    await waitFor(() =>
      expect(mockMap.setMunicipalFacilities).toHaveBeenLastCalledWith([
        expect.objectContaining({ accessibilityLabel: expect.stringContaining('İZELMAN (street parking)') }),
      ]),
    );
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

  describe('a car park that is searched by its name', () => {
    const found: GeocodeResult = {
      ...farPlace,
      primary: 'Katlı otopark',
      kind: 'CAR_PARK',
      facilityId: facility.id,
    };
    const flag = () => mockMap.setDestinationMarker.mock.lastCall?.[0];
    const card = () => screen.queryByText('Sentetik Otopark');

    it('opens as its card, without a flag over its pin', () => {
      mockUseQuery.mockReturnValue(answer([]));
      const view = renderWithProviders(<PublicExploreScreen />);
      act(() => mockMapProps.onReady?.());
      mockUseQuery.mockReturnValue(answer([], { isFetching: true, isPlaceholderData: true }));
      act(() => mockOverlayProps.onPickPlace?.(found));
      expect(flag()).toEqual({ lat: found.lat, lng: found.lng, label: 'Katlı otopark' });
      expect(card()).toBeNull();

      mockUseQuery.mockReturnValue(answer([facility]));
      view.rerender(<PublicExploreScreen />);
      expect(card()).toBeOnTheScreen();
      expect(flag()).toBeNull();

      // Chosen again, it opens again: the sheet may be hidden without having told the screen.
      mockSheetMounts.current = 0;
      act(() => mockOverlayProps.onPickPlace?.(found));
      expect(mockSheetMounts.current).toBe(1);
    });

    it('is only marked where it is gone, and does not open when a later answer has it', () => {
      mockUseQuery.mockReturnValue(answer([]));
      const view = renderWithProviders(<PublicExploreScreen />);
      act(() => mockMapProps.onReady?.());
      act(() => mockOverlayProps.onPickPlace?.(found));
      expect(flag()).toEqual({ lat: found.lat, lng: found.lng, label: 'Katlı otopark' });

      mockUseQuery.mockReturnValue(answer([facility]));
      view.rerender(<PublicExploreScreen />);
      expect(card()).toBeNull();
    });

    it.each([
      ['clears the place', () => mockOverlayProps.onClearDestination?.()],
      ['goes to the own position', () => mockOverlayProps.onLocate?.()],
      ['searches another area', () => fireEvent.press(screen.getByLabelText('Bu bölgede ara'))],
    ])('does not open by itself when the person %s before the answer', async (_step, moveOn) => {
      mockUseQuery.mockReturnValue(answer([]));
      const view = renderWithProviders(<PublicExploreScreen />);
      act(() => mockMapProps.onReady?.());
      mockUseQuery.mockReturnValue(answer([], { isFetching: true, isPlaceholderData: true }));
      act(() => mockOverlayProps.onPickPlace?.(found));
      act(() => mockMapProps.onMoveEnd?.({ lat: 38.55, lng: 27.13, zoom: 14, byGesture: true }));
      await act(async () => moveOn());
      expect(flag()).toBeNull();

      mockUseQuery.mockReturnValue(answer([facility]));
      view.rerender(<PublicExploreScreen />);
      expect(card()).toBeNull();
    });
  });

  // Product question (c): the answer that a visitor reads holds the position of the car park.
  it('opens directions to a car park without an account', async () => {
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onMunicipalTap?.(facility.id));
    fireEvent.press(screen.getByRole('button', { name: "Google Maps'te aç" }));
    await waitFor(() =>
      expect(jest.requireMock('expo-linking').openURL).toHaveBeenCalledWith(
        expect.stringMatching(/^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=38\.46/),
      ),
    );
  });

  // PG-23: an older server answers "not found" for the page of a street, after the visitor signed in.
  it.each([
    ['has', '2022-11-25', true],
    ['has not', undefined, false],
  ])('leads to the details of a street where the server %s its page', (_, sourceListDate, offered) => {
    const street = {
      ...facility,
      facilityType: 'ON_STREET' as const,
      sourceLabel: IZELMAN_ROADSIDE_SOURCE_LABEL,
      ...(sourceListDate ? { sourceListDate } : {}),
    };
    mockUseQuery.mockReturnValue(answer([street]));
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onMunicipalTap?.(street.id));
    expect(screen.getByRole('button', { name: tr['map.municipal.openInMaps'] })).toBeOnTheScreen();
    const details = screen.queryByRole('button', { name: tr['publicExplore.preview.viewDetails'] });
    expect(details !== null).toBe(offered);
  });

  // PG-7: a visitor who looks for Ankara read "none here", and nowhere that data exists for two cities.
  it('names the covered cities where a place far from them has nothing, and leads to İzmir', () => {
    const cities = 'Otopark bilgileri şimdilik İzmir ve İstanbul için var.';
    mockUseQuery.mockReturnValue(answer([]));
    mockLocation = location({ status: 'unknown', position: null });
    const view = renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    expect(screen.getByText(tr['publicExplore.summary.empty'])).toBeOnTheScreen();
    expect(screen.queryByText(cities)).toBeNull();

    act(() => mockOverlayProps.onPickPlace?.(farPlace));
    expect(screen.getByText(cities)).toBeOnTheScreen();
    mockMap.flyTo.mockClear();
    fireEvent.press(screen.getByRole('button', { name: "İzmir'i göster" }));
    expect(mockMap.flyTo).toHaveBeenLastCalledWith(expect.objectContaining(DEFAULT_MAP_CENTER));
    expect(lastQueryOrigin()).toContain(String(DEFAULT_MAP_CENTER.lat));
    expect(mockMap.setDestinationMarker).toHaveBeenLastCalledWith(null);
    expect(screen.queryByText(cities)).toBeNull();

    // The first position arrives only now: the map stays where the visitor asked to be.
    mockLocation = location();
    view.rerender(<PublicExploreScreen />);
    expect(lastQueryOrigin()).toContain(String(DEFAULT_MAP_CENTER.lat));
  });

  it('stays with the covered city when a position that was asked for before arrives', async () => {
    let deliver: (position: LatLng) => void = () => undefined;
    const refresh = jest.fn(() => new Promise<LatLng>((resolve) => { deliver = resolve; }));
    mockUseQuery.mockReturnValue(answer([]));
    mockLocation = location({ refresh });
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    act(() => mockOverlayProps.onPickPlace?.(farPlace));
    fireEvent.press(screen.getByRole('button', { name: 'Konumuma git' }));
    fireEvent.press(screen.getByRole('button', { name: "İzmir'i göster" }));
    mockMap.flyTo.mockClear();

    await act(async () => deliver(HOME));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(mockMap.flyTo).not.toHaveBeenCalled();
    expect(lastQueryOrigin()).toContain(String(DEFAULT_MAP_CENTER.lat));
  });

  it('centres a picked place and the user below the cards, as the fitted frame does', async () => {
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    fireEvent(screen.getByTestId('explore-top-overlay'), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 380 } },
    });
    // Status bar 47, gap 8, the cards, margin 16.
    const padding = { top: 47 + 8 + 380 + 16, bottom: 0 };
    mockMap.flyTo.mockClear();

    mockUseQuery.mockReturnValue(answer([]));
    act(() => mockOverlayProps.onPickPlace?.(farPlace));
    expect(mockMap.flyTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ lat: farPlace.lat, lng: farPlace.lng, padding }),
    );

    await act(async () => {
      fireEvent.press(screen.getByLabelText('Konumuma git'));
    });
    expect(mockMap.flyTo).toHaveBeenLastCalledWith(expect.objectContaining({ ...HOME, padding }));
  });

  // MM-7
  it('searches around the view after the map was dragged away, and leaves the camera there', () => {
    const view = renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    act(() => mockOverlayProps.onPickPlace?.({ ...farPlace, lat: 38.47, lng: 27.13 }));
    const moveTo = (lat: number) =>
      act(() => mockMapProps.onMoveEnd?.({ lat, lng: 27.13, zoom: 14, byGesture: true }));
    moveTo(38.4705);
    expect(screen.queryByLabelText('Bu bölgede ara')).toBeNull();
    moveTo(38.55);
    mockMap.flyTo.mockClear();
    mockMap.fitBounds.mockClear();
    mockUseQuery.mockClear();

    fireEvent.press(screen.getByLabelText('Bu bölgede ara'));
    expect(JSON.stringify(mockUseQuery.mock.calls.at(-1)?.[0].queryKey)).toContain('38.55');
    expect(mockMap.setDestinationMarker).toHaveBeenLastCalledWith(null);
    expect(screen.queryByLabelText('Bu bölgede ara')).toBeNull();

    mockUseQuery.mockReturnValue(answer([]));
    view.rerender(<PublicExploreScreen />);
    expect(mockMap.flyTo).not.toHaveBeenCalled();
    expect(mockMap.fitBounds).not.toHaveBeenCalled();
  });

  it('stays where the map was dragged to when its document reloads', () => {
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    act(() => mockMapProps.onMoveEnd?.({ lat: 38.55, lng: 27.13, zoom: 13, byGesture: true }));
    // The new document opens on these.
    expect(mockMapProps.initialCenter).toEqual({ lat: 38.55, lng: 27.13 });
    expect(mockMapProps.initialZoom).toBe(13);
    mockMap.fitBounds.mockClear();
    act(() => mockMapProps.onReady?.());
    expect(mockMap.fitBounds).not.toHaveBeenCalled();
    fireEvent.press(screen.getByLabelText('Bu bölgede ara'));
    expect(JSON.stringify(mockUseQuery.mock.calls.at(-1)?.[0].queryKey)).toContain('38.55');
  });

  it('keeps the search where it was when the first position arrives after such a reload', () => {
    mockLocation = location({ position: null, fixedAt: null });
    const view = renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    act(() => mockMapProps.onMoveEnd?.({ lat: 38.55, lng: 27.13, zoom: 13, byGesture: true }));
    act(() => mockMapProps.onReady?.());
    mockLocation = location();
    view.rerender(<PublicExploreScreen />);
    // The camera stays at the dragged place, so the way to search there must stay as well.
    expect(screen.getByLabelText('Bu bölgede ara')).toBeOnTheScreen();
  });

  it('keeps the searched area when the first position of the phone arrives late', () => {
    mockLocation = location({ position: null, fixedAt: null });
    const view = renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    act(() => mockMapProps.onMoveEnd?.({ lat: 38.55, lng: 27.13, zoom: 14, byGesture: true }));
    fireEvent.press(screen.getByLabelText('Bu bölgede ara'));
    mockLocation = location();
    view.rerender(<PublicExploreScreen />);
    expect(JSON.stringify(mockUseQuery.mock.calls.at(-1)?.[0].queryKey)).toContain('38.55');
  });

  it('tells the place search where the map stands', () => {
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onReady?.());
    act(() => mockMapProps.onMoveEnd?.({ lat: 41.01, lng: 28.97, zoom: 14, byGesture: true }));
    expect(mockOverlayProps.near).toEqual({ lat: 41.01, lng: 28.97 });
  });

  // M-D7: TanStack holds a request back without a network; that is neither an answer nor an error.
  it('says that the phone is offline instead of "none in this area"', () => {
    mockUseQuery.mockReturnValue(
      answer([], { data: undefined, isSuccess: false, isPending: true, fetchStatus: 'paused' }),
    );
    renderWithProviders(<PublicExploreScreen />);
    expect(screen.getByText(tr['map.state.offline'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['publicExplore.summary.empty'])).toBeNull();
    expect(screen.getByRole('button', { name: tr['common.retry'] })).toBeOnTheScreen();
  });

  // AY-21: as on the signed-in map.
  it('lists the car parks for whoever asks for it, over a map that is in order', () => {
    const back: (() => boolean | null | undefined)[] = [];
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      back.push(handler);
      return { remove: () => void back.splice(back.indexOf(handler), 1) };
    });
    const pressBack = () => act(() => void back.at(-1)?.());
    renderWithProviders(<PublicExploreScreen />);
    focusScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Liste' }));
    expect(screen.getByRole('header', { name: 'Yakındaki park yerleri' })).toBeOnTheScreen();
    expect(screen.queryByText(tr['map.list.body'])).not.toBeOnTheScreen();
    expect(mockMapProps.covered).toBe(true);

    // A row opens the same card as its pin, without an account; Back closes that first.
    fireEvent.press(screen.getByRole('button', { name: /^Sentetik Otopark, / }));
    expect(screen.getByText(tr['publicExplore.preview.viewDetails'])).toBeOnTheScreen();
    pressBack();
    expect(screen.queryByText(tr['publicExplore.preview.viewDetails'])).not.toBeOnTheScreen();
    expect(screen.getByText('Yakındaki park yerleri')).toBeOnTheScreen();

    fireEvent.press(screen.getByRole('button', { name: 'Harita' }));
    expect(screen.queryByText('Yakındaki park yerleri')).not.toBeOnTheScreen();
    expect(mockMapProps.covered).toBe(false);

    fireEvent.press(screen.getByRole('button', { name: 'Liste' }));
    pressBack();
    expect(screen.queryByText('Yakındaki park yerleri')).not.toBeOnTheScreen();
    jest.restoreAllMocks();
  });

  it('offers the list among the cards where they leave its button no room', () => {
    renderWithProviders(<PublicExploreScreen />);
    focusScreen();
    const lay = (testID: string, y: number, height: number) =>
      fireEvent(screen.getByTestId(testID), 'layout', { nativeEvent: { layout: { x: 0, y, width: 300, height } } });
    lay('explore-buttons', 400, 48);
    const entry = () => screen.queryByTestId('map-list-entry');
    lay('explore-top-overlay', 0, 300);
    expect(screen.getByTestId('map-list-toggle')).toHaveAccessibleName('Liste');
    expect(entry()).not.toBeOnTheScreen();
    lay('explore-top-overlay', 0, 400);
    expect(screen.queryByTestId('map-list-toggle')).not.toBeOnTheScreen();
    expect(entry()).toHaveAccessibleName('Liste');

    fireEvent.press(entry()!);
    expect(screen.getByText('Yakındaki park yerleri')).toBeOnTheScreen();
    expect(entry()).not.toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Harita' }));
    expect(entry()).toBeOnTheScreen();
    act(() => mockMapProps.onMunicipalTap?.(facility.id));
    expect(entry()).not.toBeOnTheScreen();
  });

  // The search is asked again once a minute; an empty place must not be told each time.
  it('says once that there is nothing here, also while it asks again', () => {
    const said = listenOnIos();
    const empty = tr['publicExplore.summary.empty'];
    mockUseQuery.mockReturnValue(answer([]));
    const view = renderWithProviders(<PublicExploreScreen />);
    for (const isFetching of [true, false, true, false]) {
      mockUseQuery.mockReturnValue(answer([], { isFetching }));
      view.rerender(<PublicExploreScreen />);
      expect(screen.getByText(empty)).toBeOnTheScreen();
    }
    // The list has a sentence of its own for it, which stands below that one.
    fireEvent.press(screen.getByRole('button', { name: 'Liste' }));
    expect(screen.getByText(tr['map.list.empty'])).toBeOnTheScreen();
    expect(said()).toEqual([empty]);
    jest.restoreAllMocks();
  });

  // MB-27: the signed-in map lists its results when it cannot be drawn; here nothing was left.
  it('lists the car parks when the map cannot start, until it is back', () => {
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onError?.('webgl-unsupported'));

    expect(screen.getByText('Yakındaki park yerleri')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: /^Sentetik Otopark, / }));
    expect(screen.getByText(tr['publicExplore.preview.viewDetails'])).toBeOnTheScreen();

    fireEvent.press(screen.getByRole('button', { name: tr['map.list.retryMap'] }));
    expect(mockMap.retry).toHaveBeenCalledTimes(1);
    act(() => mockMapProps.onReady?.());
    expect(screen.queryByText('Yakındaki park yerleri')).toBeNull();
  });

  it('asks again from the list when the search has failed as well', () => {
    const refetch = jest.fn();
    mockUseQuery.mockReturnValue(
      answer([], { data: undefined, error: new Error('down'), isError: true, isSuccess: false, refetch }),
    );
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockMapProps.onError?.('timeout'));

    fireEvent.press(screen.getByTestId('map-list-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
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

  // MB-21
  it('shows that it is looking, and says after ten seconds that no position came', async () => {
    jest.useFakeTimers();
    try {
      const never = jest.fn(() => new Promise(() => undefined));
      mockLocation = location({ request: never, refresh: never });
      renderWithProviders(<PublicExploreScreen />);
      const button = () => screen.getByRole('button', { name: 'Konumuma git' });
      fireEvent.press(button());
      expect(button()).toBeBusy();
      expect(screen.queryByText(tr['publicExplore.location.unavailable'])).toBeNull();

      await act(async () => void (await jest.advanceTimersByTimeAsync(10_000)));
      expect(screen.getByText(tr['publicExplore.location.unavailable'])).toBeOnTheScreen();
      expect(button()).not.toBeBusy();
    } finally {
      jest.useRealTimers();
    }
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

  // AY-16: the open search takes the place of the hint; closing it is no news.
  it('says once that the position is off', () => {
    const said = listenOnIos();
    const hint = 'Konum kapalı — İzmir civarı gösteriliyor';
    mockLocation = location({ status: 'denied', canAskAgain: true, position: null });
    renderWithProviders(<PublicExploreScreen />);
    act(() => mockOverlayProps.onSearchActiveChange?.(true));
    expect(screen.queryByText(hint)).not.toBeOnTheScreen();
    act(() => mockOverlayProps.onSearchActiveChange?.(false));
    expect(screen.getByText(hint)).toBeOnTheScreen();
    expect(said().filter((message) => message === hint)).toHaveLength(1);
    jest.restoreAllMocks();
  });

  // MMAP-13: an open Explore never read the counts again; they only aged until hidden.
  it('reads the counts again every minute while Explore is on top, and not behind a pushed screen', () => {
    const lastInterval = () =>
      (mockUseQuery.mock.calls.at(-1)?.[0] as { refetchInterval?: number | false }).refetchInterval;
    renderWithProviders(<PublicExploreScreen />);
    const cleanups = focusScreen();
    expect(lastInterval()).toBe(60_000);

    act(() => {
      for (const cleanup of cleanups) cleanup();
    });
    expect(lastInterval()).toBe(false);

    focusScreen();
    expect(lastInterval()).toBe(60_000);
  });

  it.each([
    ['card of a car park', () => act(() => mockMapProps.onMunicipalTap?.(facility.id))],
    ['list', () => fireEvent.press(screen.getByRole('button', { name: 'Liste' }))],
  ])('leaves Android Back to the screen on top while Explore is not focused, with the %s open', async (_what, open) => {
    const active = new Set<() => boolean | null | undefined>();
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      active.add(handler);
      return { remove: () => active.delete(handler) };
    });
    renderWithProviders(<PublicExploreScreen />);
    const cleanups = focusScreen();
    open();
    await waitFor(() => expect(active.size).toBe(1));

    // A pushed screen covers Explore: it stays mounted behind that, but Back is not taken.
    act(() => {
      for (const cleanup of cleanups) cleanup();
    });
    expect(active.size).toBe(0);

    focusScreen();
    expect(active.size).toBe(1);
    jest.restoreAllMocks();
  });

  it('says the permission is off and offers the settings when locate cannot ask any more', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    mockLocation = location({
      status: 'denied',
      canAskAgain: false,
      getCanAskAgain: () => false,
      position: null,
      request: jest.fn(async () => null),
      refresh: jest.fn(async () => null),
    });
    renderWithProviders(<PublicExploreScreen />);

    await act(async () => {
      fireEvent.press(screen.getByLabelText('Konumuma git'));
    });

    expect(alert).toHaveBeenCalledTimes(1);
    const [title, , buttons] = alert.mock.calls[0];
    expect(title).toBe('Konum izni kapalı');
    const settings = buttons?.find((button) => button.text === 'Ayarları aç');
    act(() => settings?.onPress?.());
    expect(openSettings).toHaveBeenCalledTimes(1);
    jest.restoreAllMocks();
  });

  it('does not send the user to the settings right after the system dialog was refused', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    // iOS: the first "Don't Allow" already makes the permission final.
    let canAskAgain = true;
    mockLocation = location({
      status: 'unknown',
      position: null,
      getCanAskAgain: () => canAskAgain,
      request: jest.fn(async () => {
        canAskAgain = false;
        return null;
      }),
      refresh: jest.fn(async () => null),
    });
    renderWithProviders(<PublicExploreScreen />);

    await act(async () => {
      fireEvent.press(screen.getByLabelText('Konumuma git'));
    });

    expect(alert).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it('offers the settings when the location permission can no longer be asked for', () => {
    mockLocation = location({ status: 'denied', canAskAgain: false, position: null });
    renderWithProviders(<PublicExploreScreen />);

    expect(screen.getByText('Ayarları aç')).toBeTruthy();
  });
});
