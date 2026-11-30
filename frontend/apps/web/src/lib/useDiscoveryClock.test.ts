import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDiscoveryClock } from './useDiscoveryClock';

describe('useDiscoveryClock (#669)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('re-reads the clock when the tab is shown again, without waiting for the next tick', () => {
    // Only Date is faked: the 30 s interval does not fire, as in a throttled background tab.
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.parse('2026-11-30T10:00:00Z');
    vi.setSystemTime(start);
    const { result } = renderHook(() => useDiscoveryClock());
    expect(result.current).toBe(start);

    vi.setSystemTime(start + 10 * 60_000);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current).toBe(start + 10 * 60_000);
  });
});
