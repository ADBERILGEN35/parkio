import React from 'react';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import type { SmartReturnSettings } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';
import { ValidationError } from '@parkio/api-client';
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

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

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
        flyTo: jest.fn(),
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
  useNearbySpots: () => ({
    data: [],
    isSuccess: true,
    isError: false,
    error: null,
    dataUpdatedAt: Date.now(),
  }),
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

    fireEvent.press(await view.findByText('Evet, arabayla'));

    expect(await view.findByText('Seçtiğiniz saat geçti. İleri bir saat seçin.')).toBeTruthy();
    expect(view.getByText('Evet, arabayla')).toBeTruthy();
    expect(shownMarks()).toEqual([]);
  });

  it('a failed no does not mark the prompt as shown either', async () => {
    mockMutations.notByCar = failingMutation(new Error('offline'));
    const view = renderWithProviders(<MapScreen />);

    fireEvent.press(await view.findByText('Hayır'));

    expect(await view.findByText('Yanıtınız kaydedilemedi. Bağlantınızı kontrol edip tekrar deneyin.')).toBeTruthy();
    expect(shownMarks()).toEqual([]);
  });

  it('a saved answer marks the prompt as shown for today and closes it', async () => {
    mockMutations.leftByCar = failingMutation(new Error('unused'));
    mockMutations.leftByCar.mutateAsync.mockResolvedValue({ ...mockSettings, todayStatus: 'LEFT_BY_CAR' } as never);
    const view = renderWithProviders(<MapScreen />);

    fireEvent.press(await view.findByText('Evet, arabayla'));

    await waitFor(() => expect(shownMarks()).toEqual([['sr-prompt-shown', '2026-11-30']]));
    await waitFor(() => expect(view.queryByText('Evet, arabayla')).toBeNull());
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

    expect(await view.findByText('Evet, arabayla')).toBeTruthy();
  });

  it("drops yesterday's plan banner at local midnight, and asks about the new day from 05:00", async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 29, 23, 59, 30) });
    serveSmartReturn(yesterdaysPlan);
    const view = renderWithProviders(<MapScreen />);

    expect(await view.findByText('Akıllı Dönüş 18:30')).toBeTruthy();
    expect(view.queryByText('Evet, arabayla')).toBeNull();

    // 00:00:01: the plan is gone, and the morning prompt waits for the morning.
    await act(async () => {
      jest.advanceTimersByTime(31_000);
    });
    expect(view.queryByText('Akıllı Dönüş 18:30')).toBeNull();
    expect(view.queryByText('Evet, arabayla')).toBeNull();

    // 04:59:59, then 05:00:00.
    await act(async () => {
      jest.advanceTimersByTime(5 * 60 * 60 * 1000 - 2_000);
    });
    expect(view.queryByText('Evet, arabayla')).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    expect(await view.findByText('Evet, arabayla')).toBeTruthy();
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
    expect(view.queryByText('Evet, arabayla')).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(2 * 60 * 60 * 1000);
    });
    expect(await view.findByText('Evet, arabayla')).toBeTruthy();
  });
});
