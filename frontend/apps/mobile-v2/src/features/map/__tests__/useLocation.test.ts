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

  it('keeps the same position for a move of a few metres', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    mocked.getForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42, 27.14));
    const { result } = renderHook(() => useLocation({ refreshOnResume: true }));
    await waitFor(() => expect(result.current.position).not.toBeNull());
    const first = result.current.position;

    jest.setSystemTime(1_000_000 + 60_000);
    mocked.getCurrentPositionAsync.mockResolvedValueOnce(fix(38.42005, 27.14));
    await resume();

    await waitFor(() => expect(mocked.getCurrentPositionAsync).toHaveBeenCalledTimes(2));
    expect(result.current.position).toBe(first);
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
