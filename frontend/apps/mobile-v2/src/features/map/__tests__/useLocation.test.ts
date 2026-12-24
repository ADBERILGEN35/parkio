import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import * as Location from 'expo-location';
import { useLocation } from '../hooks';

jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  getForegroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
}));

const mocked = Location as jest.Mocked<typeof Location>;

/** #683 (MAP-05): a denied permission or a missing fix used to fail silently. */
describe('useLocation reports why there is no position', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocked.getForegroundPermissionsAsync.mockResolvedValue({
      granted: false,
      canAskAgain: true,
    } as never);
  });

  it('reports a denied permission', async () => {
    mocked.requestForegroundPermissionsAsync.mockResolvedValue({
      granted: false,
      canAskAgain: false,
    } as never);
    const { result } = renderHook(() => useLocation());
    await waitFor(() => expect(mocked.getForegroundPermissionsAsync).toHaveBeenCalled());

    let position: unknown = 'unset';
    await act(async () => {
      position = await result.current.request();
    });

    expect(position).toBeNull();
    expect(result.current.status).toBe('denied');
    expect(result.current.error).toBe('denied');
  });

  it('reports a missing fix when permission is granted but no position comes', async () => {
    mocked.requestForegroundPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
    } as never);
    mocked.getCurrentPositionAsync.mockRejectedValue(new Error('Location unavailable'));
    const { result } = renderHook(() => useLocation());
    await waitFor(() => expect(mocked.getForegroundPermissionsAsync).toHaveBeenCalled());

    await act(async () => {
      await result.current.request();
    });

    expect(result.current.status).toBe('granted');
    expect(result.current.error).toBe('unavailable');
  });

  it('clears the error once a position arrives', async () => {
    mocked.requestForegroundPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
    } as never);
    mocked.getCurrentPositionAsync
      .mockRejectedValueOnce(new Error('Location unavailable'))
      .mockResolvedValueOnce({ coords: { latitude: 38.42, longitude: 27.14, accuracy: 10 } } as never);
    const { result } = renderHook(() => useLocation());
    await waitFor(() => expect(mocked.getForegroundPermissionsAsync).toHaveBeenCalled());

    await act(async () => {
      await result.current.request();
    });
    expect(result.current.error).toBe('unavailable');

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.error).toBeNull();
    expect(result.current.position).toEqual({ lat: 38.42, lng: 27.14 });
  });
});

/** MB-15: the parking start takes its own fix, so it needs only the answer about the permission. */
describe('useLocation asks for the permission alone', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocked.getForegroundPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true } as never);
  });

  it('answers at once when it is granted, and reads the position in the background', async () => {
    mocked.requestForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
    let arrive!: (value: never) => void;
    mocked.getCurrentPositionAsync.mockReturnValue(new Promise((resolve) => (arrive = resolve)) as never);
    const { result } = renderHook(() => useLocation());
    await waitFor(() => expect(mocked.getForegroundPermissionsAsync).toHaveBeenCalled());

    let granted: unknown = 'no answer';
    await act(async () => {
      granted = await result.current.requestPermission();
    });
    expect(granted).toBe(true);
    expect(result.current.status).toBe('granted');
    expect(result.current.position).toBeNull();
    // The start's own read may ask to switch location on; this one must not ask a second time.
    expect(mocked.getCurrentPositionAsync).toHaveBeenCalledWith(
      expect.objectContaining({ mayShowUserSettingsDialog: false }),
    );

    await act(async () => arrive({ coords: { latitude: 38.42, longitude: 27.14, accuracy: 10 } } as never));
    expect(result.current.position).toEqual({ lat: 38.42, lng: 27.14 });
  });

  it('says no when it is refused', async () => {
    mocked.requestForegroundPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false } as never);
    const { result } = renderHook(() => useLocation());
    await waitFor(() => expect(mocked.getForegroundPermissionsAsync).toHaveBeenCalled());

    let granted: unknown = 'no answer';
    await act(async () => {
      granted = await result.current.requestPermission();
    });
    expect(granted).toBe(false);
    expect(result.current.status).toBe('denied');
    expect(result.current.getCanAskAgain()).toBe(false);
    expect(mocked.getCurrentPositionAsync).not.toHaveBeenCalled();
  });
});

function fix(latitude: number, longitude: number, accuracy = 10) {
  return { coords: { latitude, longitude, accuracy } } as never;
}

/** The position and the permission were read once per screen mount. */
describe('useLocation keeps the position and the permission current', () => {
  let appStateListener: ((state: AppStateStatus) => void) | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    appStateListener = null;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      appStateListener = listener as (state: AppStateStatus) => void;
      return { remove: jest.fn() } as never;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function resume() {
    await act(async () => {
      appStateListener?.('active');
    });
  }

  it('reads the position again when the app comes back to the foreground', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    mocked.getForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42, 27.14));
    const { result } = renderHook(() => useLocation({ refreshOnResume: true }));
    await waitFor(() => expect(result.current.position).toEqual({ lat: 38.42, lng: 27.14 }));

    jest.setSystemTime(1_000_000 + 60_000);
    // About 3 km further.
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.447, 27.14));
    await resume();

    await waitFor(() => expect(result.current.position).toEqual({ lat: 38.447, lng: 27.14 }));
  });

  // With location switched off, Android would open "turn on location" at every repeated read.
  it('lets only a read the user asked for open the system dialog', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    mocked.getForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockResolvedValue(fix(38.42, 27.14));
    const { result } = renderHook(() => useLocation({ refreshOnResume: true }));
    await waitFor(() => expect(result.current.position).not.toBeNull());
    const mayAsk = () => mocked.getCurrentPositionAsync.mock.calls.at(-1)?.[0]?.mayShowUserSettingsDialog;

    jest.setSystemTime(1_000_000 + 60_000);
    await act(async () => result.current.recheck?.());
    expect(mocked.getCurrentPositionAsync).toHaveBeenCalledTimes(2);
    expect(mayAsk()).toBe(false);

    await act(async () => {
      await result.current.refresh();
    });
    expect(mayAsk()).toBe(true);
  });

  it('keeps the position for GPS jitter on a background re-read, with the new accuracy', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    mocked.getForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42, 27.14, 80));
    const { result } = renderHook(() => useLocation({ refreshOnResume: true }));
    await waitFor(() => expect(result.current.position).not.toBeNull());
    const first = result.current.position;

    jest.setSystemTime(1_000_000 + 60_000);
    // About 5 m away.
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42005, 27.14, 12));
    await resume();

    await waitFor(() => expect(result.current.accuracy).toBe(12));
    expect(result.current.position).toBe(first);
    expect(result.current.fixedAt).toBe(1_000_000 + 60_000);
  });

  it('share step: an explicit refresh takes a better fix a few metres away', async () => {
    // LocationStep: request() first, then "Konumuma git" calls refresh().
    mocked.getForegroundPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true } as never);
    mocked.requestForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync
      .mockResolvedValueOnce(fix(38.42, 27.14, 80))
      // About 20 m away, much more accurate.
      .mockResolvedValueOnce(fix(38.42018, 27.14, 12));
    const { result } = renderHook(() => useLocation());
    await waitFor(() => expect(mocked.getForegroundPermissionsAsync).toHaveBeenCalled());

    await act(async () => {
      await result.current.request();
    });
    expect(result.current.accuracy).toBe(80);

    let refreshed: unknown = null;
    let accuracyOfFix: number | null = null;
    const { refresh, getAccuracy } = result.current;
    await act(async () => {
      refreshed = await refresh();
      // Read before React renders again, as the share step does to store it with the pin.
      accuracyOfFix = getAccuracy();
    });
    expect(refreshed).toEqual({ lat: 38.42018, lng: 27.14 });
    expect(accuracyOfFix).toBe(12);
    expect(result.current.position).toEqual({ lat: 38.42018, lng: 27.14 });
    expect(result.current.accuracy).toBe(12);
  });

  it('Smart Return picker: refresh after the mount fix takes the new fix', async () => {
    mocked.getForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync
      .mockResolvedValueOnce(fix(38.42, 27.14, 60))
      .mockResolvedValueOnce(fix(38.42018, 27.14, 10));
    const { result } = renderHook(() => useLocation());
    await waitFor(() => expect(result.current.position).toEqual({ lat: 38.42, lng: 27.14 }));

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.position).toEqual({ lat: 38.42018, lng: 27.14 });
    expect(result.current.accuracy).toBe(10);
  });

  it('park here: a request granted indoors waits for its fix past the mount timeout', async () => {
    jest.useFakeTimers();
    mocked.getForegroundPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true } as never);
    mocked.requestForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
    let deliver: (value: unknown) => void = () => undefined;
    mocked.getCurrentPositionAsync.mockReturnValue(
      new Promise((resolve) => {
        deliver = resolve;
      }) as never,
    );
    const { result } = renderHook(() => useLocation({ fixTimeoutMs: 8_000 }));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });

    let requested: Promise<unknown> = Promise.resolve();
    await act(async () => {
      requested = result.current.request();
      await jest.advanceTimersByTimeAsync(15_000);
    });
    expect(result.current.error ?? null).toBeNull();

    await act(async () => {
      deliver(fix(38.42, 27.14));
      await requested;
    });
    await expect(requested).resolves.toEqual({ lat: 38.42, lng: 27.14 });
  });

  function deferredFix() {
    let deliver: (value: unknown) => void = () => undefined;
    const promise = new Promise((resolve) => {
      deliver = resolve;
    });
    return { promise: promise as never, deliver };
  }

  it('does not let a slow background fix replace a newer explicit one', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    mocked.getForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42, 27.14));
    const { result } = renderHook(() => useLocation({ refreshOnResume: true }));
    await waitFor(() => expect(result.current.position).toEqual({ lat: 38.42, lng: 27.14 }));

    jest.setSystemTime(1_000_000 + 60_000);
    const slow = deferredFix();
    mocked.getCurrentPositionAsync.mockReturnValueOnce(slow.promise);
    await resume();
    await waitFor(() => expect(mocked.getCurrentPositionAsync).toHaveBeenCalledTimes(2));

    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.45, 27.14));
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.position).toEqual({ lat: 38.45, lng: 27.14 });

    // The background read ends last, about 1 km from the newer fix.
    await act(async () => {
      slow.deliver(fix(38.46, 27.14));
      await slow.promise;
    });
    expect(result.current.position).toEqual({ lat: 38.45, lng: 27.14 });
  });

  it('reads a new position when the permission comes back soon after a revoke', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    mocked.getForegroundPermissionsAsync.mockResolvedValueOnce({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42, 27.14));
    const { result } = renderHook(() => useLocation({ refreshOnResume: true }));
    await waitFor(() => expect(result.current.position).not.toBeNull());

    jest.setSystemTime(1_000_000 + 2_000);
    mocked.getForegroundPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: true } as never);
    await resume();
    await waitFor(() => expect(result.current.position).toBeNull());

    // Granted again in Settings a few seconds later.
    jest.setSystemTime(1_000_000 + 5_000);
    mocked.getForegroundPermissionsAsync.mockResolvedValueOnce({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.43, 27.14));
    await resume();
    await waitFor(() => expect(result.current.position).toEqual({ lat: 38.43, lng: 27.14 }));
    expect(result.current.status).toBe('granted');
  });

  it('does not bring back a position cleared by a revoke', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    mocked.getForegroundPermissionsAsync.mockResolvedValueOnce({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42, 27.14));
    const { result } = renderHook(() => useLocation({ refreshOnResume: true }));
    await waitFor(() => expect(result.current.position).not.toBeNull());

    jest.setSystemTime(1_000_000 + 60_000);
    const slow = deferredFix();
    mocked.getForegroundPermissionsAsync.mockResolvedValueOnce({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockReturnValueOnce(slow.promise);
    await resume();
    await waitFor(() => expect(mocked.getCurrentPositionAsync).toHaveBeenCalledTimes(2));

    // An "Allow once" grant expired while that read was still running.
    mocked.getForegroundPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: true } as never);
    await resume();
    await waitFor(() => expect(result.current.position).toBeNull());

    await act(async () => {
      slow.deliver(fix(38.43, 27.14));
      await slow.promise;
    });
    expect(result.current.position).toBeNull();
  });

  it('drops the position when the permission is revoked in Settings', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    mocked.getForegroundPermissionsAsync.mockResolvedValueOnce({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42, 27.14));
    const { result } = renderHook(() => useLocation({ refreshOnResume: true }));
    await waitFor(() => expect(result.current.position).not.toBeNull());

    mocked.getForegroundPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: true } as never);
    await resume();

    await waitFor(() => expect(result.current.status).toBe('unknown'));
    expect(result.current.position).toBeNull();
    expect(result.current.fixedAt ?? null).toBeNull();
  });

  it('notices a permission granted in Settings', async () => {
    mocked.getForegroundPermissionsAsync.mockResolvedValueOnce({
      granted: false,
      canAskAgain: false,
    } as never);
    const { result } = renderHook(() => useLocation({ refreshOnResume: true }));
    await waitFor(() => expect(result.current.status).toBe('denied'));

    mocked.getForegroundPermissionsAsync.mockResolvedValueOnce({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42, 27.14));
    await resume();

    await waitFor(() => expect(result.current.status).toBe('granted'));
    await waitFor(() => expect(result.current.position).toEqual({ lat: 38.42, lng: 27.14 }));
  });

  it('reports an approximate location', async () => {
    mocked.getForegroundPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      android: { accuracy: 'coarse' },
    } as never);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42, 27.14, 1200));
    const { result } = renderHook(() => useLocation());

    await waitFor(() => expect(result.current.position).not.toBeNull());
    expect(result.current.approximate).toBe(true);
  });

  it('treats a precise fix as exact', async () => {
    mocked.getForegroundPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      android: { accuracy: 'fine' },
    } as never);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42, 27.14, 12));
    const { result } = renderHook(() => useLocation());

    await waitFor(() => expect(result.current.position).not.toBeNull());
    expect(result.current.approximate).toBe(false);
  });

  it('stops waiting for a fix that never comes', async () => {
    jest.useFakeTimers();
    mocked.getForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockReturnValue(new Promise(() => undefined) as never);
    const { result } = renderHook(() => useLocation({ fixTimeoutMs: 8_000 }));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(result.current.error ?? null).toBeNull();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(8_000);
    });
    expect(result.current.error).toBe('unavailable');
  });
});
