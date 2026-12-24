import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestQueryClient } from '@/test/utils';
import { rememberGivenBack, useGivenBack } from './givenBackSpot';

describe('the spots this account gave back', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('are all remembered while the tab is open, also when no page has asked for them for long', () => {
    vi.useFakeTimers();
    const client = createTestQueryClient();
    const isGivenBack = (spotId: string) =>
      renderHook(() => useGivenBack(spotId), {
        wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
      }).result.current;

    rememberGivenBack(client, 'first');
    rememberGivenBack(client, 'second');
    vi.advanceTimersByTime(60 * 60_000);

    expect(isGivenBack('first')).toBe(true);
    expect(isGivenBack('second')).toBe(true);
    expect(isGivenBack('another')).toBe(false);
  });
});
