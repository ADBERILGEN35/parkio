import { act, renderHook } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { NetworkError } from '@parkio/api-client';
import type { LocationState } from '@/features/map/hooks';
import { useAuthStore } from '@/state/authStore';
import { useStartParkingSession } from '../useStartParkingSession';
import * as api from '@/services/api';

jest.mock('expo-location', () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5, BestForNavigation: 6 },
  getLastKnownPositionAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
}));

jest.mock('@/services/api', () => ({
  parkingApi: {
    startParkingSession: jest.fn(),
    getActiveParkingSession: jest.fn(),
  },
}));

jest.mock('@/hooks/useOnlineStatus', () => ({
  useOnlineStatus: jest.fn(() => true),
}));

const Location = jest.requireMock('expo-location') as {
  getLastKnownPositionAsync: jest.Mock;
  getCurrentPositionAsync: jest.Mock;
  getForegroundPermissionsAsync: jest.Mock;
};

const NOW = Date.parse('2026-11-30T09:00:00Z');
// Read once when the map mounted: the user's home, before they drove away.
const HOME = { lat: 41.01, lng: 29.01 };
// Where the car actually is.
const CAR = { latitude: 41.05, longitude: 29.05 };
// The Balanced fix that `request()` reads when permission is granted again.
const GRANT_FIX = { lat: 41.03, lng: 29.03 };

const sessionFixture = {
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'ACTIVE' as const,
  parkingSource: 'MANUAL' as const,
  startedAt: '2026-11-30T09:00:00Z',
  endedAt: null,
  latitude: CAR.latitude,
  longitude: CAR.longitude,
  estimatedFee: null,
  lastConfirmedAt: '2026-11-30T09:00:00Z',
  completionType: null,
};

function fix(coords: { latitude: number; longitude: number }, accuracy: number, ageMs: number) {
  return { coords: { ...coords, accuracy }, timestamp: NOW - ageMs };
}

function staleMapLocation(overrides: Partial<LocationState> = {}): LocationState {
  return {
    status: 'granted',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position: HOME,
    accuracy: 30,
    getAccuracy: () => 30,
    requestPermission: jest.fn(async () => true),
    request: jest.fn(async () => GRANT_FIX),
    refresh: jest.fn(async () => HOME),
    ...overrides,
  };
}

function renderStart(location: LocationState) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return renderHook(() => useStartParkingSession(location), { wrapper });
}

const startMock = api.parkingApi.startParkingSession as jest.Mock;

describe('useStartParkingSession never submits a stale location (#668)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Drop queued once-values too, so one test's leftovers cannot reach the next.
    for (const mock of [Location.getLastKnownPositionAsync, Location.getCurrentPositionAsync, startMock]) {
      mock.mockReset();
    }
    jest.useFakeTimers({ now: NOW });
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'a@b.c', displayName: 'A', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(null);
    Location.getForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true });
  });

  afterEach(() => {
    jest.useRealTimers();
    onlineManager.setOnline(true);
  });

  it('takes a new high-accuracy fix instead of the position read when the map mounted', async () => {
    // The OS cache only holds the home fix from ten minutes ago.
    Location.getLastKnownPositionAsync.mockResolvedValue(fix({ latitude: HOME.lat, longitude: HOME.lng }, 30, 600_000));
    Location.getCurrentPositionAsync.mockResolvedValue(fix(CAR, 8, 0));
    startMock.mockResolvedValueOnce(sessionFixture);
    const { result } = renderStart(staleMapLocation());

    await act(async () => {
      await result.current.start();
    });

    expect(startMock).toHaveBeenCalledTimes(1);
    expect(startMock.mock.calls[0][0]).toEqual(CAR);
    expect(Location.getCurrentPositionAsync).toHaveBeenCalledWith(
      expect.objectContaining({ accuracy: 4 }),
    );
    expect(result.current.phase).toBe('idle');
  });

  it('a timeout fails the start and never falls back to the old position', async () => {
    Location.getLastKnownPositionAsync.mockResolvedValue(null);
    Location.getCurrentPositionAsync.mockReturnValue(new Promise(() => {}));
    const { result } = renderStart(staleMapLocation());

    await act(async () => {
      const pending = result.current.start();
      await jest.advanceTimersByTimeAsync(15_000);
      await pending;
    });

    expect(result.current.phase).toBe('locationTimeout');
    expect(startMock).not.toHaveBeenCalled();
  });

  it('a permission error at fix time stops the start and the retry asks for permission again', async () => {
    Location.getLastKnownPositionAsync.mockResolvedValue(null);
    Location.getCurrentPositionAsync.mockRejectedValueOnce(
      Object.assign(new Error('Location permission is required to do this operation'), {
        code: 'ERR_DENIED_FOREGROUND_LOCATION_PERMISSION',
      }),
    );
    Location.getForegroundPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true });
    const location = staleMapLocation();
    const { result } = renderStart(location);

    await act(async () => {
      await result.current.start();
    });

    expect(result.current.phase).toBe('permissionDeniedAsk');
    expect(startMock).not.toHaveBeenCalled();

    Location.getCurrentPositionAsync.mockResolvedValue(fix(CAR, 8, 0));
    startMock.mockResolvedValueOnce(sessionFixture);
    await act(async () => {
      await result.current.retry();
    });

    expect(location.requestPermission).toHaveBeenCalledTimes(1);
    expect(Location.getCurrentPositionAsync).toHaveBeenLastCalledWith({ accuracy: 4 });
    expect(startMock).toHaveBeenCalledTimes(1);
    expect(startMock.mock.calls[0][0]).toEqual(CAR);
  });

  it('a retry after a timeout takes a new fix and submits it', async () => {
    Location.getLastKnownPositionAsync.mockResolvedValue(null);
    Location.getCurrentPositionAsync
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce(fix(CAR, 8, 0));
    startMock.mockResolvedValueOnce(sessionFixture);
    const { result } = renderStart(staleMapLocation());

    await act(async () => {
      const pending = result.current.start();
      await jest.advanceTimersByTimeAsync(15_000);
      await pending;
    });
    expect(result.current.phase).toBe('locationTimeout');

    await act(async () => {
      await result.current.retry();
    });

    expect(Location.getCurrentPositionAsync).toHaveBeenCalledTimes(2);
    expect(startMock).toHaveBeenCalledTimes(1);
    const [body, key] = startMock.mock.calls[0];
    expect(body).toEqual(CAR);
    expect(typeof key).toBe('string');
    expect(result.current.phase).toBe('idle');
  });

  it('approximate location permission ends in the Settings phase, not a retry it cannot pass', async () => {
    Location.getForegroundPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      ios: { scope: 'whenInUse', accuracy: 'reduced' },
    });
    const { result } = renderStart(staleMapLocation());

    await act(async () => {
      await result.current.start();
    });

    expect(result.current.phase).toBe('preciseLocationOff');
    expect(startMock).not.toHaveBeenCalled();
  });

  it('checks connectivity again after the fix, which can take up to 15 s', async () => {
    Location.getLastKnownPositionAsync.mockResolvedValue(null);
    Location.getCurrentPositionAsync.mockImplementation(async () => {
      onlineManager.setOnline(false);
      return fix(CAR, 8, 0);
    });
    const { result } = renderStart(staleMapLocation());

    await act(async () => {
      await result.current.start();
    });

    expect(result.current.phase).toBe('offline');
    expect(startMock).not.toHaveBeenCalled();
  });

  it("drops the previous user's attempt after a sign-out and sign-in without a remount", async () => {
    const OTHER = { latitude: 41.07, longitude: 29.07 };
    Location.getLastKnownPositionAsync.mockResolvedValue(null);
    Location.getCurrentPositionAsync
      .mockResolvedValueOnce(fix(CAR, 8, 0))
      .mockResolvedValueOnce(fix(OTHER, 8, 0));
    startMock.mockRejectedValueOnce(new NetworkError('lost')).mockResolvedValueOnce(sessionFixture);
    const { result } = renderStart(staleMapLocation());

    await act(async () => {
      await result.current.start();
    });
    expect(result.current.phase).toBe('ambiguous');

    await act(async () => {
      useAuthStore.getState().clearSession();
      useAuthStore.setState({
        status: 'authenticated',
        user: { id: 'user-2', email: 'b@b.c', displayName: 'B', roles: ['USER'] } as never,
      });
    });
    await act(async () => {
      await result.current.start();
    });

    expect(startMock).toHaveBeenCalledTimes(2);
    const [[, firstKey], [secondBody, secondKey]] = startMock.mock.calls;
    expect(secondBody).toEqual(OTHER);
    expect(secondKey).not.toBe(firstKey);
    expect(Location.getCurrentPositionAsync).toHaveBeenCalledTimes(2);
  });

  it('an ambiguous retry resends the first fix under the same key without a new fix', async () => {
    Location.getLastKnownPositionAsync.mockResolvedValue(null);
    Location.getCurrentPositionAsync
      .mockResolvedValueOnce(fix(CAR, 8, 0))
      .mockResolvedValue(fix({ latitude: 41.09, longitude: 29.09 }, 8, 0));
    startMock.mockRejectedValueOnce(new NetworkError('lost')).mockResolvedValueOnce(sessionFixture);
    const { result } = renderStart(staleMapLocation());

    await act(async () => {
      await result.current.start();
    });
    expect(result.current.phase).toBe('ambiguous');

    await act(async () => {
      await result.current.retry();
    });

    expect(startMock).toHaveBeenCalledTimes(2);
    const [[firstBody, firstKey], [secondBody, secondKey]] = startMock.mock.calls;
    expect(firstBody).toEqual(CAR);
    expect(secondBody).toEqual(CAR);
    expect(secondKey).toBe(firstKey);
    expect(Location.getCurrentPositionAsync).toHaveBeenCalledTimes(1);
  });

  // MSHARE-09: a "Tekrar dene" an hour later started the session at the old street.
  describe('an unclear attempt older than two minutes', () => {
    const LATER = NOW + 3 * 60_000;
    const STREET_B = { latitude: 41.07, longitude: 29.07 };

    async function leaveUnclear() {
      Location.getLastKnownPositionAsync.mockResolvedValue(null);
      Location.getCurrentPositionAsync.mockResolvedValueOnce(fix(CAR, 8, 0));
      startMock.mockRejectedValueOnce(new NetworkError('lost'));
      const rendered = renderStart(staleMapLocation());
      await act(async () => {
        await rendered.result.current.start();
      });
      expect(rendered.result.current.phase).toBe('ambiguous');
      jest.setSystemTime(LATER);
      Location.getCurrentPositionAsync.mockResolvedValue({ coords: { ...STREET_B, accuracy: 8 }, timestamp: LATER });
      return rendered;
    }

    it('takes a new fix under a new key when no session was started', async () => {
      const { result } = await leaveUnclear();
      startMock.mockResolvedValueOnce({ ...sessionFixture, latitude: STREET_B.latitude, longitude: STREET_B.longitude });

      await act(async () => {
        await result.current.retry();
      });

      expect(startMock).toHaveBeenCalledTimes(2);
      const [[, firstKey], [secondBody, secondKey]] = startMock.mock.calls;
      expect(secondBody).toEqual(STREET_B);
      expect(secondKey).not.toBe(firstKey);
      expect(result.current.phase).toBe('idle');
    });

    it('does not send it again when it did start the session', async () => {
      const { result } = await leaveUnclear();
      (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(sessionFixture);

      await act(async () => {
        await result.current.retry();
      });

      expect(startMock).toHaveBeenCalledTimes(1);
      expect(result.current.phase).toBe('idle');
      expect(result.current.attemptKey).toBeNull();
    });

    it('still resends the same place under the same key within two minutes', async () => {
      Location.getLastKnownPositionAsync.mockResolvedValue(null);
      Location.getCurrentPositionAsync.mockResolvedValueOnce(fix(CAR, 8, 0));
      startMock.mockRejectedValueOnce(new NetworkError('lost')).mockResolvedValueOnce(sessionFixture);
      const { result } = renderStart(staleMapLocation());
      await act(async () => {
        await result.current.start();
      });
      jest.setSystemTime(NOW + 90_000);
      await act(async () => {
        await result.current.retry();
      });
      const [[, firstKey], [secondBody, secondKey]] = startMock.mock.calls;
      expect(secondBody).toEqual(CAR);
      expect(secondKey).toBe(firstKey);
    });
  });
});
