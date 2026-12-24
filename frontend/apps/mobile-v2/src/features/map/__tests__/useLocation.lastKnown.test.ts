import { act, renderHook, waitFor } from '@testing-library/react-native';
import * as Location from 'expo-location';
import { useLocation } from '../hooks';

jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  getForegroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(),
}));

const mocked = Location as jest.Mocked<typeof Location>;

const NOW = Date.parse('2026-12-01T09:00:00Z');
const fix = (latitude: number, timestamp = NOW) =>
  ({ coords: { latitude, longitude: 27.14, accuracy: 20 }, timestamp }) as never;

function deferredFix() {
  let deliver: (value: unknown) => void = () => undefined;
  mocked.getCurrentPositionAsync.mockReturnValueOnce(
    new Promise((resolve) => {
      deliver = resolve;
    }) as never,
  );
  return (value: unknown) => act(async () => deliver(value));
}

/** MB-21: the first search of the map waited up to ten seconds although a position was at hand. */
describe('useLocation starts from the last known position', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: NOW, doNotFake: ['setTimeout', 'setInterval', 'setImmediate'] });
    mocked.getForegroundPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true } as never);
    mocked.getLastKnownPositionAsync.mockResolvedValue(fix(38.42, NOW - 180_000));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives it, with its own time, until the first fix arrives', async () => {
    const deliver = deferredFix();
    const { result } = renderHook(() => useLocation({ lastKnownFirst: true }));
    await waitFor(() => expect(result.current.position).toEqual({ lat: 38.42, lng: 27.14 }));
    expect(result.current.provisional).toBe(true);
    expect(result.current.fixedAt).toBe(NOW - 180_000);
    // Older or coarser than this it does not say where the user is.
    expect(mocked.getLastKnownPositionAsync).toHaveBeenCalledWith({
      maxAge: 10 * 60_000,
      requiredAccuracy: 500,
    });

    await deliver(fix(38.45));
    expect(result.current.position).toEqual({ lat: 38.45, lng: 27.14 });
    expect(result.current.provisional).toBe(false);
    expect(result.current.fixedAt).toBe(NOW);
  });

  it('keeps it when the first fix is a few metres away, so that nothing is searched again', async () => {
    const deliver = deferredFix();
    const { result } = renderHook(() => useLocation({ lastKnownFirst: true }));
    await waitFor(() => expect(result.current.position).not.toBeNull());
    const start = result.current.position;

    await deliver(fix(38.4201));
    expect(result.current.position).toBe(start);
    expect(result.current.provisional).toBe(false);
    expect(result.current.fixedAt).toBe(NOW);
  });

  it('does not put it over a fix that came first', async () => {
    let known: (value: unknown) => void = () => undefined;
    mocked.getLastKnownPositionAsync.mockReturnValue(
      new Promise((resolve) => {
        known = resolve;
      }) as never,
    );
    mocked.getCurrentPositionAsync.mockResolvedValue(fix(38.45));
    const { result } = renderHook(() => useLocation({ lastKnownFirst: true }));
    await waitFor(() => expect(result.current.position).toEqual({ lat: 38.45, lng: 27.14 }));

    await act(async () => known(fix(38.42, NOW - 180_000)));
    expect(result.current.position).toEqual({ lat: 38.45, lng: 27.14 });
    expect(result.current.provisional).toBe(false);
  });

  it.each([
    ['there is none', () => mocked.getLastKnownPositionAsync.mockResolvedValue(null)],
    ['it cannot be read', () => mocked.getLastKnownPositionAsync.mockRejectedValue(new Error('synthetic'))],
  ])('waits for the first fix when %s', async (_name, arrange) => {
    arrange();
    const deliver = deferredFix();
    const { result } = renderHook(() => useLocation({ lastKnownFirst: true }));
    await waitFor(() => expect(mocked.getLastKnownPositionAsync).toHaveBeenCalled());
    expect(result.current.position).toBeNull();
    await deliver(fix(38.45));
    expect(result.current.position).toEqual({ lat: 38.45, lng: 27.14 });
  });

  it('is only for a screen that asks for it: a saved place needs a new fix', async () => {
    const deliver = deferredFix();
    const { result } = renderHook(() => useLocation());
    await waitFor(() => expect(mocked.getCurrentPositionAsync).toHaveBeenCalled());
    expect(mocked.getLastKnownPositionAsync).not.toHaveBeenCalled();
    expect(result.current.position).toBeNull();
    await deliver(fix(38.45));
    expect(result.current.provisional).toBe(false);
  });
});
