import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Spot } from '@parkio/types';
import { MY_SPOTS_LIMIT, mySpotsQueryOptions, ownSpotQueryOptions } from '@/data/query-options/parking';

/**
 * The caller's own record of a spot, or null when it is not theirs. The my-spots list holds only
 * the newest spots, so a spot missing from a full list is asked for on its own; a shorter list
 * holds every spot, and a missing one is not the caller's.
 */
export function useOwnSpot(spotId: string | null | undefined): {
  ownSpot: Spot | null;
  refetch: () => void;
} {
  const mySpots = useQuery({ ...mySpotsQueryOptions(), staleTime: 30_000 });
  const listed = spotId ? (mySpots.data?.find((candidate) => candidate.id === spotId) ?? null) : null;
  const listIsCapped = (mySpots.data?.length ?? 0) >= MY_SPOTS_LIMIT;
  const readAlone = Boolean(spotId) && mySpots.data !== undefined && listed === null && listIsCapped;
  const single = useQuery({
    ...ownSpotQueryOptions(spotId ?? ''),
    enabled: readAlone,
    staleTime: 30_000,
  });
  const refetchList = mySpots.refetch;
  const refetchSingle = single.refetch;
  const refetch = useCallback(() => {
    void refetchList();
    if (readAlone) void refetchSingle();
  }, [readAlone, refetchList, refetchSingle]);
  return { ownSpot: listed ?? (readAlone ? (single.data ?? null) : null), refetch };
}
