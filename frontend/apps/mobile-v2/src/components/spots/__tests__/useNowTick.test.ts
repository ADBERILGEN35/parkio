import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { useNowTick } from '../FreshnessRing';

describe('useNowTick (#669)', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('re-reads the clock when the app becomes active, without waiting for the next tick', () => {
    let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
      onAppStateChange = handler as (state: AppStateStatus) => void;
      return { remove: jest.fn() } as never;
    });
    const start = Date.parse('2026-11-30T10:00:00Z');
    jest.useFakeTimers({ now: start });
    const { result } = renderHook(() => useNowTick(30_000));
    expect(result.current).toBe(start);

    // A suspended app runs no timers: the clock moves on while the interval does not fire.
    jest.setSystemTime(start + 10 * 60_000);
    act(() => onAppStateChange?.('active'));

    expect(result.current).toBe(start + 10 * 60_000);
  });
});

describe('useNowTick when paused', () => {
  afterEach(() => jest.useRealTimers());

  it('reads the clock again as soon as it runs again', () => {
    const start = Date.parse('2026-11-30T10:00:00Z');
    jest.useFakeTimers({ now: start });
    const { result, rerender } = renderHook(({ enabled }: { enabled: boolean }) => useNowTick(60_000, enabled), {
      initialProps: { enabled: true },
    });
    rerender({ enabled: false });
    jest.setSystemTime(start + 10 * 60_000);
    rerender({ enabled: true });
    act(() => jest.advanceTimersByTime(1));
    expect(result.current).toBe(start + 10 * 60_000);
  });
});
