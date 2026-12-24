import React from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { ServerError } from '@parkio/api-client';
import type { ParkingSessionResponse, PublicSpot } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockNearbySpots = jest.fn();
const mockFlyTo = jest.fn();
const mockMapProps: { current: Record<string, (value?: unknown) => void> } = { current: {} };
const mockOverlayProps: { current: Record<string, (value?: unknown) => void> } = { current: {} };
const mockSession: { current: ParkingSessionResponse | null } = { current: null };
const mockClaimSpot = jest.fn();
const mockReadSession = jest.fn();
const mockToast = jest.fn();

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: false, smartParkingAssistant: false },
  },
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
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
      <ReactNative.View testID="bottom-sheet">{children}</ReactNative.View>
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
  MapSearchOverlay: (props: typeof mockOverlayProps.current) => {
    mockOverlayProps.current = props;
    return null;
  },
}));
jest.mock('@/features/map/hooks', () => ({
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
  useNearbySpots: (...args: unknown[]) => mockNearbySpots(...args),
  useNearbyMunicipalFacilities: () => ({ data: undefined, isSuccess: false, fetchStatus: 'idle' }),
}));
jest.mock('@/features/spots/useSpotPhoto', () => ({
  useSpotPhoto: () => ({ data: null, isError: false, refetch: jest.fn() }),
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
  useActiveParkingSession: () => ({ data: mockSession.current, isPending: false }),
}));
jest.mock('@/services/api', () => ({
  usersApi: { getMyVehicle: jest.fn(async () => ({ vehicleType: null, plate: null })) },
  parkingApi: {
    getActiveParkingSession: async () => mockReadSession(),
    claimSpot: () => mockClaimSpot(),
  },
}));
jest.mock('@/providers/ToastProvider', () => ({ useToast: () => ({ show: mockToast }) }));

import MapScreen from '../../../../app/(main)/(tabs)/map';

const GONE = 'Seçtiğiniz park yeri artık listede yok. Süresi dolmuş ya da başka biri almış olabilir.';
/** Metres to the north of the driver, as degrees of latitude. */
const north = (metres: number) => 38.424 + metres / 111_195;

function spot(name: string, metres: number, overrides: Partial<PublicSpot> = {}): PublicSpot {
  return {
    id: `spot-${name}`,
    mediaId: `media-${name}`,
    latitude: north(metres),
    longitude: 27.143,
    addressText: `Synthetic street ${name}`,
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['ANY'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    viewerOwnsSpot: false,
    expiresAt: new Date(Date.now() + 40 * 60_000).toISOString(),
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    ...overrides,
  };
}

function answers(data: PublicSpot[], overrides: Record<string, unknown> = {}) {
  mockNearbySpots.mockReturnValue({
    data,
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
}

const near = spot('near', 80);
const next = spot('next', 240);
const far = spot('far', 610);

function open(chosen: PublicSpot) {
  act(() => mockMapProps.current.onSpotTap?.(chosen.id));
  expect(screen.getByText(chosen.addressText ?? '')).toBeOnTheScreen();
}

/** PG-24: the card of a taken or ended spot closed by itself, without a word or a next one. */
describe('MapScreen when the chosen spot leaves the results', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSession.current = null;
    mockReadSession.mockReturnValue(null);
    answers([near, far, next]);
  });
  afterEach(() => jest.useRealTimers());

  it('says so, and leads to the nearest other spot', () => {
    const view = renderWithProviders(<MapScreen />);
    open(near);
    expect(screen.queryByText(GONE)).toBeNull();

    answers([far, next]);
    view.rerender(<MapScreen />);
    expect(screen.queryByText('Synthetic street near')).toBeNull();
    expect(screen.getAllByText(GONE)).toHaveLength(1);

    fireEvent.press(screen.getByRole('button', { name: 'En yakın diğer yer: 240 m' }));
    expect(screen.getByText('Synthetic street next')).toBeOnTheScreen();
    expect(mockFlyTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ lat: next.latitude, lng: next.longitude }),
    );
    expect(screen.queryByText(GONE)).toBeNull();
  });

  it('stays until it is closed, also with nothing else to offer', () => {
    jest.useFakeTimers();
    const view = renderWithProviders(<MapScreen />);
    open(near);
    // One's own spot and one that may be taken are no place to send a driver to.
    answers([
      spot('own', 50, { viewerOwnsSpot: true }),
      spot('warned', 60, { status: 'SUSPICIOUS', communityWarning: 'MAYBE_TAKEN' }),
    ]);
    view.rerender(<MapScreen />);
    act(() => jest.advanceTimersByTime(20_000));
    expect(screen.getByText(GONE)).toBeOnTheScreen();
    expect(screen.queryByText(/En yakın diğer yer/)).toBeNull();

    fireEvent.press(screen.getByRole('button', { name: 'Kapat' }));
    expect(screen.queryByText(GONE)).toBeNull();
  });

  it('says it when the time runs out while the phone cannot refresh', () => {
    jest.useFakeTimers();
    const ending = spot('ending', 80, { expiresAt: new Date(Date.now() + 20_000).toISOString() });
    answers([ending, next], { isSuccess: false, isError: true, error: new Error('no answer') });
    renderWithProviders(<MapScreen />);
    open(ending);
    act(() => jest.advanceTimersByTime(31_000));
    expect(screen.queryByText('Synthetic street ending')).toBeNull();
    expect(screen.getByText(GONE)).toBeOnTheScreen();
  });

  it('is silent about a spot that the driver closed', () => {
    const view = renderWithProviders(<MapScreen />);
    open(next);
    act(() => mockMapProps.current.onMapTap?.());
    answers([far]);
    view.rerender(<MapScreen />);
    expect(screen.queryByText(GONE)).toBeNull();
  });

  // The map reads again every 30 seconds and with every reconnect, so its answer can come before the one of the claim.
  describe('while the driver takes it', () => {
    /** What the server keeps once the driver has taken it. */
    function recordOf({ id: spotId, latitude, longitude }: PublicSpot): ParkingSessionResponse {
      const startedAt = new Date().toISOString();
      return {
        id: 'session-near',
        status: 'ACTIVE',
        parkingSource: 'COMMUNITY',
        startedAt,
        endedAt: null,
        latitude,
        longitude,
        estimatedFee: null,
        lastConfirmedAt: startedAt,
        completionType: null,
        spotId,
      };
    }

    async function claim(chosen: PublicSpot) {
      const answer = { ok: () => {}, fail: (_error?: Error) => {} };
      mockClaimSpot.mockReturnValue(
        new Promise((resolve, reject) => {
          answer.ok = () => resolve({ ...chosen, status: 'FILLED' });
          answer.fail = (error = new Error('no answer')) => reject(error);
        }),
      );
      const view = renderWithProviders(<MapScreen />);
      open(chosen);
      fireEvent.press(screen.getByRole('button', { name: 'Buraya park ettim' }));
      // The question has the same words on its button.
      fireEvent.press(screen.getAllByRole('button', { name: 'Buraya park ettim' }).at(-1)!);
      await waitFor(() => expect(mockClaimSpot).toHaveBeenCalledTimes(1));
      return { view, answer };
    }

    it.each([
      ['before', true],
      ['after', false],
    ])('says nothing when the map leaves it out %s the answer', async (_when, mapFirst) => {
      const { view, answer } = await claim(near);
      const leaveOut = () => {
        answers([far, next]);
        view.rerender(<MapScreen />);
      };
      if (mapFirst) leaveOut();
      expect(screen.queryByText(GONE)).toBeNull();

      await act(async () => answer.ok());
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('İyi park etmeler! +10 puan', 'success'));
      // The claim counts as on its way until just after its message; a card could only come then.
      await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
      if (!mapFirst) leaveOut();
      expect(screen.queryByText('Synthetic street near')).toBeNull();
      expect(screen.queryByText(GONE)).toBeNull();
    });

    it('says it once the claim has failed', async () => {
      const { view, answer } = await claim(near);
      answers([far, next]);
      view.rerender(<MapScreen />);
      expect(screen.queryByText(GONE)).toBeNull();

      await act(async () => answer.fail());
      expect(await screen.findByText(GONE)).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'En yakın diğer yer: 240 m' })).toBeOnTheScreen();
    });

    it('says nothing when only the answer was lost: the parking record names the spot', async () => {
      const { view, answer } = await claim(near);
      await act(async () => answer.fail());
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.any(String), 'error'));

      mockSession.current = recordOf(near);
      answers([far, next]);
      view.rerender(<MapScreen />);
      expect(screen.queryByText('Synthetic street near')).toBeNull();
      expect(screen.queryByText(GONE)).toBeNull();
    });

    it('counts as taken when the gateway gave up on the answer and the record is there', async () => {
      const { answer } = await claim(near);
      mockReadSession.mockReturnValue(recordOf(near));
      const gaveUp = { code: 'SERVICE_UNAVAILABLE', message: '', traceId: 'trace-test', timestamp: '' };
      await act(async () => answer.fail(new ServerError(503, gaveUp)));
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('İyi park etmeler! +10 puan', 'success'));
      expect(mockToast).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Synthetic street near')).toBeNull();
    });
  });

  it('is silent about the own spot, which its owner may have ended', () => {
    const own = spot('own', 50, { viewerOwnsSpot: true });
    answers([own, next]);
    const view = renderWithProviders(<MapScreen />);
    open(own);
    answers([next]);
    view.rerender(<MapScreen />);
    expect(screen.queryByText('Synthetic street own')).toBeNull();
    expect(screen.queryByText(GONE)).toBeNull();
  });

  it('is silent about a spot that only a search elsewhere leaves out, and forgets it with a new search', () => {
    const view = renderWithProviders(<MapScreen />);
    const searchAt = (lat: number) => {
      act(() => mockMapProps.current.onMoveEnd?.({ lat, lng: 27.143, zoom: 15 }));
      act(() => mockOverlayProps.current.onSearchArea?.());
    };
    // The pin of the area before is still drawn while the new area loads.
    answers([near], { isPlaceholderData: true, isFetching: true });
    searchAt(38.5);
    open(near);
    answers([]);
    view.rerender(<MapScreen />);
    expect(screen.queryByText('Synthetic street near')).toBeNull();
    expect(screen.queryByText(GONE)).toBeNull();

    answers([near]);
    searchAt(38.424);
    open(near);
    answers([]);
    view.rerender(<MapScreen />);
    expect(screen.getByText(GONE)).toBeOnTheScreen();
    searchAt(38.6);
    expect(screen.queryByText(GONE)).toBeNull();
  });
});
