import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/state/authStore';
import { clearUserSessionQueries } from './sessionQueryCache';

/**
 * Bridges auth identity transitions to the Query cache (WP-07).
 * Navigation/redirect ownership stays in Expo Router layouts; this only
 * clears user-scoped server state when the authenticated identity changes.
 *
 * It clears inside the store change itself (#673), before anything renders for
 * the new identity: the next user's first render can never read the previous
 * user's cached data, and the queries that render starts are never removed.
 */
export function SessionQueryCacheSync() {
  const queryClient = useQueryClient();

  useEffect(
    () =>
      useAuthStore.subscribe((state, previous) => {
        if ((state.user?.id ?? null) !== (previous.user?.id ?? null)) {
          void clearUserSessionQueries(queryClient);
        }
      }),
    [queryClient],
  );

  return null;
}
