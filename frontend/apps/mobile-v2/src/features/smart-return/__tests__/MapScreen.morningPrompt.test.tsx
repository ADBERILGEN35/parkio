import React from 'react';
import { AppState, Modal, type AppStateStatus } from 'react-native';
import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import type { SmartReturnSettings } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';
import { NetworkError, ValidationError } from '@parkio/api-client';
import { useAuthStore } from '@/state/authStore';
import { usersApi } from '@/services/api';
import { readJson, writeJson } from '@/services/jsonStore';
import MapScreen from '../../../../app/(main)/(tabs)/map';

const mockMunicipalDiscovery = jest.fn(() => false);
const mockNearbyMunicipal = jest.fn((..._args: unknown[]) => ({
  data: [],
  isFetching: false,
  isSuccess: true,
  isError: false,
  error: null,
}));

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

// Route params live in a small store, so a screen's setParams re-renders it. A focus effect runs as an
// effect: its cleanup, as on leaving the screen, runs on unmount.
const mockRoute = { params: {} as Record<string, string | undefined>, listeners: new Set<() => void>() };

jest.mock('expo-router', () => {
  const ReactLocal = jest.requireActual<typeof import('react')>('react');
  const setParams = (params: Record<string, string | undefined>) => {
    mockRoute.params = { ...mockRoute.params, ...params };
    mockRoute.listeners.forEach((listener) => listener());
  };
  const navigation = { setParams };
  return {
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), setParams }),
    useNavigation: () => navigation,
    useLocalSearchParams: () =>
      ReactLocal.useSyncExternalStore(
        (listener: () => void) => {
          mockRoute.listeners.add(listener);
          return () => mockRoute.listeners.delete(listener);
        },
        () => mockRoute.params,
      ),
    useFocusEffect: (effect: () => void | (() => void)) => ReactLocal.useEffect(effect, [effect]),
  };
});

const mockFlyTo = jest.fn();
const mockNearbySpots = jest.fn();

jest.mock('expo-linking', () => ({
  openSettings: jest.fn(async () => undefined),
  canOpenURL: jest.fn(async () => true),
  openURL: jest.fn(async () => undefined),
}));

jest.mock('@gorhom/bottom-sheet', () => {
  const ReactLocal = jest.requireActual<typeof import('react')>('react');
  const ReactNative = jest.requireActual<typeof import('react-native')>('react-native');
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
  const ReactLocal = jest.requireActual<typeof import('react')>('react');
  const ReactNative = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MapSurface: ReactLocal.forwardRef((_props: unknown, ref: React.Ref<unknown>) => {
      ReactLocal.useImperativeHandle(ref, () => ({
        flyTo: mockFlyTo,
        setUserLocation: jest.fn(),
        setSpots: jest.fn(),
        setSelected: jest.fn(),
        setMunicipalFacilities: jest.fn(),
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
  useNearbySpots: (...args: unknown[]) => {
    mockNearbySpots(...args);
    return { data: [], isSuccess: true, isError: false, error: null, dataUpdatedAt: Date.now() };
  },
  useNearbyMunicipalFacilities: (...args: unknown[]) => mockNearbyMunicipal(...args),
  usePlaceSearch: () => ({ data: [], isFetching: false }),
  useRecentSearches: () => ({ recent: [], push: jest.fn() }),
}));

// Settings as user-service returns them: enabled, a saved home, today not answered yet.
const mockSettings: SmartReturnSettings = {
  enabled: true,
  homeLatitude: 38.4237,
  homeLongitude: 27.1428,
  homeLabel: 'Ev',
  defaultReturnTime: '18:30:00',
  reminderLeadMinutes: 15,
  lastPromptDate: null,
  todayStatus: 'UNKNOWN',
  todayExpectedReturnAt: null,
  todayReturnCheckCompletedAt: null,
  todayNotificationSentAt: null,
};

// Both mutation styles fail like the server does. `mutate` calls its callbacks as React Query would.
function failingMutation(error: Error) {
  return {
    isPending: false,
    mutate: jest.fn((variables: unknown, options?: { onError?: (e: Error, v: unknown) => void; onSettled?: (d: undefined, e: Error, v: unknown) => void }) => {
      options?.onError?.(error, variables);
      options?.onSettled?.(undefined, error, variables);
    }),
    mutateAsync: jest.fn(() => Promise.reject(error)),
  };
}

const mockMutations: { leftByCar: ReturnType<typeof failingMutation>; notByCar: ReturnType<typeof failingMutation> } = {
  leftByCar: failingMutation(new Error('unset')),
  notByCar: failingMutation(new Error('unset')),
};

// The real settings query (served by a spy on usersApi.getSmartReturn), with stubbed answers.
jest.mock('@/features/smart-return/useSmartReturn', () => ({
  ...jest.requireActual<typeof import('@/features/smart-return/useSmartReturn')>(
    '@/features/smart-return/useSmartReturn',
  ),
  useSmartReturnMutations: () => mockMutations,
  todayAt: (hours: number, minutes: number) => `today ${hours}:${minutes}`,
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


const pastTimeError = () =>
  new ValidationError(400, {
    code: 'INVALID_REQUEST',
    message: 'expectedReturnAt must be in the future',
    traceId: 't',
    timestamp: '2026-11-30T08:00:00Z',
  });

function signIn() {
  useAuthStore.setState({
    status: 'authenticated',
    user: { id: 'user-1', email: 'demo@parkio.dev', displayName: 'Demo', roles: ['USER'] } as never,
    sessionEpoch: 1,
  });
}

function serveSmartReturn(settings: SmartReturnSettings) {
  jest.spyOn(usersApi, 'getSmartReturn').mockResolvedValue(settings);
}

function shownMarks() {
  return (writeJson as jest.Mock).mock.calls.filter(([key]) => key === 'sr-prompt-shown');
}

describe('MapScreen morning prompt (#682 SHARE-09)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: new Date(2026, 10, 30, 8, 0, 0) });
    (readJson as jest.Mock).mockResolvedValue(null);
    serveSmartReturn(mockSettings);
    signIn();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('a failed yes shows a Turkish error and does not mark the prompt as shown', async () => {
    mockMutations.leftByCar = failingMutation(pastTimeError());
    const view = renderWithProviders(<MapScreen />);

    fireEvent.press(await view.findByText('Evet, araçla'));

    expect(await view.findByText('Seçtiğiniz saat geçti. İleri bir saat seçin.')).toBeTruthy();
    expect(view.getByText('Evet, araçla')).toBeTruthy();
    expect(shownMarks()).toEqual([]);
  });

  it('a failed no does not mark the prompt as shown either', async () => {
    mockMutations.notByCar = failingMutation(new NetworkError('offline'));
    const view = renderWithProviders(<MapScreen />);

    fireEvent.press(await view.findByText('Hayır'));

    expect(await view.findByText('Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.')).toBeTruthy();
    expect(shownMarks()).toEqual([]);
  });

  it('a saved answer marks the prompt as shown for today and closes it', async () => {
    mockMutations.leftByCar = failingMutation(new Error('unused'));
    mockMutations.leftByCar.mutateAsync.mockResolvedValue({ ...mockSettings, todayStatus: 'LEFT_BY_CAR' } as never);
    const view = renderWithProviders(<MapScreen />);

    fireEvent.press(await view.findByText('Evet, araçla'));

    await waitFor(() => expect(shownMarks()).toEqual([['sr-prompt-shown', '2026-11-30']]));
    await waitFor(() => expect(view.queryByText('Evet, araçla')).not.toBeOnTheScreen());
    expect(mockMutations.leftByCar.mutateAsync).toHaveBeenCalledWith('today 18:30');
  });
});

describe('MapScreen Smart Return across the local day boundary (#717)', () => {
  // Yesterday (the 29th): the prompt was shown and answered. Device-local times throughout.
  const yesterdaysPlan: SmartReturnSettings = {
    ...mockSettings,
    lastPromptDate: '2026-11-29',
    todayStatus: 'LEFT_BY_CAR',
    todayExpectedReturnAt: new Date(2026, 10, 29, 18, 30).toISOString(),
    todayDate: '2026-11-29',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (readJson as jest.Mock).mockImplementation(async (key: string) =>
      key === 'sr-prompt-shown' ? '2026-11-29' : null,
    );
    signIn();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("asks again the next morning when the settings still hold yesterday's answer", async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 30, 8, 0, 0) });
    // A response cached before midnight: "not by car" on the 29th.
    serveSmartReturn({ ...yesterdaysPlan, todayStatus: 'NOT_BY_CAR', todayExpectedReturnAt: null });
    const view = renderWithProviders(<MapScreen />);

    expect(await view.findByText('Evet, araçla')).toBeTruthy();
  });

  it("drops yesterday's plan banner at local midnight, and asks about the new day from 05:00", async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 29, 23, 59, 30) });
    serveSmartReturn(yesterdaysPlan);
    const view = renderWithProviders(<MapScreen />);

    expect(await view.findByText('Akıllı Dönüş 18:30')).toBeTruthy();
    expect(view.queryByText('Evet, araçla')).toBeNull();

    // 00:00:01: the plan is gone, and the morning prompt waits for the morning.
    await act(async () => {
      jest.advanceTimersByTime(31_000);
    });
    expect(view.queryByText('Akıllı Dönüş 18:30')).toBeNull();
    expect(view.queryByText('Evet, araçla')).toBeNull();

    // 04:59:59, then 05:00:00.
    await act(async () => {
      jest.advanceTimersByTime(5 * 60 * 60 * 1000 - 2_000);
    });
    expect(view.queryByText('Evet, araçla')).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    expect(await view.findByText('Evet, araçla')).toBeTruthy();
  });

  it('a map opened after midnight waits for 05:00 to ask', async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 30, 3, 0, 0) });
    serveSmartReturn({ ...mockSettings, lastPromptDate: '2026-11-29' });
    const view = renderWithProviders(<MapScreen />);
    // Let the settings load and the prompt effect run.
    for (let second = 0; second < 5; second += 1) {
      await act(async () => {
        jest.advanceTimersByTime(1_000);
      });
    }
    expect(usersApi.getSmartReturn).toHaveBeenCalled();
    expect(view.queryByText('Evet, araçla')).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(2 * 60 * 60 * 1000);
    });
    expect(await view.findByText('Evet, araçla')).toBeTruthy();
  });
});

describe('MapScreen morning prompt after the app was away (#737)', () => {
  // Storage that keeps what the screen writes, so a dismissal is remembered.
  let stored: Map<string, unknown>;
  let appStateListeners: ((state: AppStateStatus) => void)[];

  // Yesterday (the 29th) the prompt was shown, so its mark is for the 29th.
  beforeEach(() => {
    jest.clearAllMocks();
    stored = new Map<string, unknown>([['sr-prompt-shown', '2026-11-29']]);
    (readJson as jest.Mock).mockImplementation(async (key: string) => stored.get(key) ?? null);
    (writeJson as jest.Mock).mockImplementation(async (key: string, value: unknown) => {
      stored.set(key, value);
    });
    appStateListeners = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      appStateListeners.push(listener as (state: AppStateStatus) => void);
      return { remove: jest.fn() } as never;
    });
    signIn();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    (writeJson as jest.Mock).mockImplementation(async () => undefined);
  });

  /** The app goes to the background, the phone sleeps until `wakeAt` (no timer runs), and the app returns. */
  async function sleepUntil(wakeAt: Date) {
    act(() => appStateListeners.forEach((listener) => listener('background')));
    jest.setSystemTime(wakeAt);
    await act(async () => {
      appStateListeners.forEach((listener) => listener('active'));
    });
  }

  async function settle() {
    for (let step = 0; step < 3; step += 1) {
      await act(async () => {
        jest.advanceTimersByTime(1_000);
      });
    }
  }

  // MM-16: the map stays mounted behind the other tabs for days.
  it('brings a closed plan banner back with the plan of the next day', async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 29, 12, 0, 0) });
    const plan = (day: number, date: string) => ({
      ...mockSettings,
      lastPromptDate: date,
      todayStatus: 'LEFT_BY_CAR' as const,
      todayExpectedReturnAt: new Date(2026, 10, day, 18, day).toISOString(),
      todayDate: date,
    });
    serveSmartReturn(plan(29, '2026-11-29'));
    const view = renderWithProviders(<MapScreen />);
    await settle();
    expect(view.getByText('Akıllı Dönüş 18:29')).toBeTruthy();
    fireEvent.press(view.getAllByLabelText('Kapat')[0]);
    expect(view.queryByText('Akıllı Dönüş 18:29')).toBeNull();

    serveSmartReturn(plan(30, '2026-11-30'));
    await sleepUntil(new Date(2026, 10, 30, 12, 0, 0));
    await act(async () => {
      await view.queryClient.invalidateQueries();
    });
    await settle();
    expect(view.getByText('Akıllı Dönüş 18:30')).toBeTruthy();
  });

  it('asks the first time the app is back at or after 05:00, also when the day rolled over before the phone slept', async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 29, 23, 59, 30) });
    serveSmartReturn({
      ...mockSettings,
      lastPromptDate: '2026-11-29',
      todayStatus: 'LEFT_BY_CAR',
      todayExpectedReturnAt: new Date(2026, 10, 29, 18, 30).toISOString(),
      todayDate: '2026-11-29',
    });
    const view = renderWithProviders(<MapScreen />);
    expect(await view.findByText('Akıllı Dönüş 18:30')).toBeTruthy();

    // The day rolls over with the app open, then the phone sleeps.
    await act(async () => {
      jest.advanceTimersByTime(31_000);
    });
    expect(view.queryByText('Akıllı Dönüş 18:30')).toBeNull();

    // Back at 04:30: still too early.
    await sleepUntil(new Date(2026, 10, 30, 4, 30, 0));
    await settle();
    expect(view.queryByText('Evet, araçla')).toBeNull();

    // Back at 07:00: asks at once.
    await sleepUntil(new Date(2026, 10, 30, 7, 0, 0));
    expect(await view.findByText('Evet, araçla')).toBeTruthy();
  });

  it('asks from 05:00 when yesterday ended without an answer, on a map left open across midnight', async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 29, 23, 59, 30) });
    // Dismissed yesterday without an answer: UNKNOWN on both days.
    serveSmartReturn({ ...mockSettings, lastPromptDate: '2026-11-29' });
    const view = renderWithProviders(<MapScreen />);
    await settle();
    expect(usersApi.getSmartReturn).toHaveBeenCalled();
    expect(view.queryByText('Evet, araçla')).toBeNull();

    // From 23:59:33 to 04:59:59: still nothing.
    await act(async () => {
      jest.advanceTimersByTime(5 * 60 * 60 * 1000 + 26_000);
    });
    expect(view.queryByText('Evet, araçla')).toBeNull();

    // The first check at or after 05:00 asks.
    await act(async () => {
      jest.advanceTimersByTime(31_000);
    });
    expect(await view.findByText('Evet, araçla')).toBeTruthy();
  });

  it('stays closed for the rest of the day once dismissed', async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 30, 7, 0, 0) });
    serveSmartReturn({ ...mockSettings, lastPromptDate: '2026-11-29' });
    const view = renderWithProviders(<MapScreen />);
    expect(await view.findByText('Evet, araçla')).toBeTruthy();

    await act(async () => {
      view.UNSAFE_getByType(Modal).props.onRequestClose();
    });
    expect(stored.get('sr-prompt-shown')).toBe('2026-11-30');
    expect(view.queryByText('Evet, araçla')).toBeNull();

    // Back in the app at 09:00, and the settings refetch with a change.
    await sleepUntil(new Date(2026, 10, 30, 9, 0, 0));
    serveSmartReturn({ ...mockSettings, lastPromptDate: '2026-11-30' });
    await act(async () => {
      await view.queryClient.refetchQueries();
    });
    await settle();
    expect(view.queryByText('Evet, araçla')).toBeNull();
  });
});

describe('MapScreen opened from the Smart Return return notification (#780)', () => {
  // The day reopened once the plan's check completed: today is not answered yet.
  const reopened: SmartReturnSettings = { ...mockSettings, lastPromptDate: '2026-12-01' };
  let appStateListeners: ((state: AppStateStatus) => void)[];

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: new Date(2026, 11, 2, 8, 0, 0) });
    (readJson as jest.Mock).mockImplementation(async (key: string) =>
      key === 'sr-prompt-shown' ? '2026-12-01' : null,
    );
    appStateListeners = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      appStateListeners.push(listener as (state: AppStateStatus) => void);
      return { remove: jest.fn() } as never;
    });
    mockRoute.params = { smartReturn: '1' };
    serveSmartReturn(reopened);
    signIn();
  });

  /** The phone is locked with the map open: no timer runs until the app is active again at `wakeAt`. */
  async function sleepUntil(wakeAt: Date) {
    act(() => appStateListeners.forEach((listener) => listener('background')));
    jest.setSystemTime(wakeAt);
    await act(async () => {
      appStateListeners.forEach((listener) => listener('active'));
    });
  }

  function tapReturnNotification() {
    act(() => {
      mockRoute.params = { ...mockRoute.params, smartReturn: '1' };
      mockRoute.listeners.forEach((listener) => listener());
    });
  }

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    mockRoute.params = {};
  });

  async function settle() {
    for (let step = 0; step < 3; step += 1) {
      await act(async () => {
        jest.advanceTimersByTime(1_000);
      });
    }
  }

  it('shows parking around home first, and holds the morning prompt', async () => {
    const view = renderWithProviders(<MapScreen />);

    expect(await view.findByText('Kayıtlı evinizin yakınındaki park yerleri gösteriliyor.')).toBeTruthy();
    await settle();
    expect(mockFlyTo).toHaveBeenCalledWith(expect.objectContaining({ lat: 38.4237, lng: 27.1428 }));
    expect(view.queryByText('Evet, araçla')).toBeNull();
  });

  // EN-3: the notice was sent for a search with this distance, so the map must ask the same.
  it('searches around home with the stored Smart Return distance until the outcome is closed', async () => {
    const preferences = jest
      .spyOn(usersApi, 'getMyPreferences')
      .mockResolvedValue({ preferredRadiusMeters: 2500 } as never);
    const view = renderWithProviders(<MapScreen />);
    const outcome = await view.findByTestId('smart-return-outcome');
    await settle();
    expect(mockNearbySpots.mock.lastCall?.slice(0, 3)).toEqual([{ lat: 38.4237, lng: 27.1428 }, 2500, 10]);
    expect(view.getByLabelText('2,5 km içinde aranıyor')).toBeTruthy();

    fireEvent.press(within(outcome).getByLabelText('Kapat'));
    await settle();
    expect(mockNearbySpots.mock.lastCall?.[1]).toBe(1000);
    expect(preferences).toHaveBeenCalledTimes(1);
  });

  it('searches the usual distance when the stored one cannot be read', async () => {
    jest.spyOn(usersApi, 'getMyPreferences').mockRejectedValue(new Error('offline'));
    const view = renderWithProviders(<MapScreen />);
    await view.findByTestId('smart-return-outcome');
    await settle();
    expect(mockNearbySpots.mock.lastCall?.slice(0, 2)).toEqual([{ lat: 38.4237, lng: 27.1428 }, 1000]);
  });

  it('asks once the visitor dismisses the return outcome', async () => {
    const view = renderWithProviders(<MapScreen />);
    const outcome = await view.findByTestId('smart-return-outcome');
    await settle();

    fireEvent.press(within(outcome).getByLabelText('Kapat'));

    expect(await view.findByText('Evet, araçla')).toBeTruthy();
    expect(view.queryByTestId('smart-return-outcome')).toBeNull();
  });

  it('ends when the app goes to the background, so the next open asks', async () => {
    // Tapped at 01:20, after the plan's check completed at 01:15.
    jest.useFakeTimers({ now: new Date(2026, 11, 2, 1, 20, 0) });
    const view = renderWithProviders(<MapScreen />);
    expect(await view.findByTestId('smart-return-outcome')).toBeTruthy();
    await settle();

    // The phone is locked with the map open, and Parkio is opened again at 08:30.
    await sleepUntil(new Date(2026, 11, 2, 8, 30, 0));

    expect(await view.findByText('Evet, araçla')).toBeTruthy();
    expect(view.queryByTestId('smart-return-outcome')).toBeNull();
  });

  it('ends when the local day changes with the map open', async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 1, 23, 59, 30) });
    const view = renderWithProviders(<MapScreen />);
    expect(await view.findByTestId('smart-return-outcome')).toBeTruthy();

    // 00:00:01 on the 2nd.
    await act(async () => {
      jest.advanceTimersByTime(31_000);
    });

    expect(view.queryByTestId('smart-return-outcome')).toBeNull();
    // Before 05:00, so the morning prompt waits.
    expect(view.queryByText('Evet, araçla')).toBeNull();
  });

  it('a fresh tap shows the return outcome first, also over a prompt that is open', async () => {
    mockRoute.params = {};
    const view = renderWithProviders(<MapScreen />);
    expect(await view.findByText('Evet, araçla')).toBeTruthy();

    tapReturnNotification();

    expect(await view.findByTestId('smart-return-outcome')).toBeTruthy();
    expect(view.queryByText('Evet, araçla')).toBeNull();

    fireEvent.press(within(view.getByTestId('smart-return-outcome')).getByLabelText('Kapat'));
    expect(await view.findByText('Evet, araçla')).toBeTruthy();
  });

  // #788: a warm app last active the evening before. The tap's route param can render before
  // `useNowTick`'s `active` handler reads the clock again, so `nowMs` is still from the evening.
  describe('on a warm resume the next morning', () => {
    async function tapNextMorningBeforeTheClockIsReadAgain() {
      jest.useFakeTimers({ now: new Date(2026, 11, 1, 21, 0, 0) });
      mockRoute.params = {};
      const view = renderWithProviders(<MapScreen />);
      await settle();
      expect(view.queryByTestId('smart-return-outcome')).toBeNull();

      // The phone is locked in the evening; no timer runs while it sleeps.
      act(() => appStateListeners.forEach((listener) => listener('background')));
      // The next morning the visitor taps the return notification: the route param renders first.
      jest.setSystemTime(new Date(2026, 11, 2, 8, 0, 0));
      tapReturnNotification();
      expect(await view.findByTestId('smart-return-outcome')).toBeTruthy();
      // Then the app is active, and the map's clock catches up with the new day.
      await act(async () => {
        appStateListeners.forEach((listener) => listener('active'));
      });
      await settle();
      return view;
    }

    it('keeps the return outcome once the clock catches up, and holds the morning prompt', async () => {
      const view = await tapNextMorningBeforeTheClockIsReadAgain();

      expect(view.getByTestId('smart-return-outcome')).toBeTruthy();
      expect(view.queryByText('Evet, araçla')).toBeNull();
    });

    it('still ends it when the app goes to the background', async () => {
      const view = await tapNextMorningBeforeTheClockIsReadAgain();

      await sleepUntil(new Date(2026, 11, 2, 8, 30, 0));

      expect(view.queryByTestId('smart-return-outcome')).toBeNull();
      expect(await view.findByText('Evet, araçla')).toBeTruthy();
    });

    it('still ends it when the local day changes later', async () => {
      const view = await tapNextMorningBeforeTheClockIsReadAgain();

      // From 08:00:03 on the 2nd to 00:01:03 on the 3rd, with the map open: past the first 30 s tick
      // of the new day.
      await act(async () => {
        jest.advanceTimersByTime(16 * 60 * 60 * 1_000 + 60_000);
      });

      expect(view.queryByTestId('smart-return-outcome')).toBeNull();
    });
  });

  it('ends the return outcome when the visitor leaves the map, so a later open asks', async () => {
    const view = renderWithProviders(<MapScreen />);
    await view.findByTestId('smart-return-outcome');
    view.unmount();
    expect(mockRoute.params.smartReturn).toBeUndefined();

    const later = renderWithProviders(<MapScreen />);
    expect(await later.findByText('Evet, araçla')).toBeTruthy();
    expect(later.queryByTestId('smart-return-outcome')).toBeNull();
  });
});
