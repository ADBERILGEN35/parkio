import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { meKeys, notificationsKeys } from '@/data/keys';
import { GAMIFICATION_FOLLOW_UP_MS, invalidateGamificationQueries } from './gamificationCache';

describe('invalidateGamificationQueries', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refreshes points and notifications again after the services had time to write them', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    client.setQueryData(meKeys.stats(), { totalPoints: 10 });
    client.setQueryData(notificationsKeys.unreadCount(), { count: 0 });

    await invalidateGamificationQueries(client);
    expect(client.getQueryState(meKeys.stats())?.isInvalidated).toBe(true);

    client.setQueryData(meKeys.stats(), { totalPoints: 30 });
    client.setQueryData(notificationsKeys.unreadCount(), { count: 1 });
    expect(client.getQueryState(notificationsKeys.unreadCount())?.isInvalidated).toBe(false);

    await vi.advanceTimersByTimeAsync(GAMIFICATION_FOLLOW_UP_MS);

    expect(client.getQueryState(meKeys.stats())?.isInvalidated).toBe(true);
    expect(client.getQueryState(notificationsKeys.unreadCount())?.isInvalidated).toBe(true);
  });
});
