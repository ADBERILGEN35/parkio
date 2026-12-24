import { useCallback } from 'react';
import { useFocusEffect } from 'expo-router';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';

const REFRESH_AFTER_MS = 60_000;

/**
 * A tab stays mounted, so no mount refreshes its values again: points, rank and trust kept standing
 * as they were at the first visit (MB-22). Each visit reads those older than a minute once more.
 * `keys` is a module constant; a new array on each render would refresh on each render.
 */
export function useRefreshOnFocus(keys: readonly QueryKey[]): void {
  const queryClient = useQueryClient();
  useFocusEffect(
    useCallback(() => {
      for (const queryKey of keys) {
        void queryClient.refetchQueries(
          {
            queryKey,
            exact: true,
            type: 'active',
            predicate: ({ state }) => Date.now() - state.dataUpdatedAt > REFRESH_AFTER_MS,
          },
          // The first visit finds its reads under way.
          { cancelRefetch: false },
        );
      }
    }, [keys, queryClient]),
  );
}
