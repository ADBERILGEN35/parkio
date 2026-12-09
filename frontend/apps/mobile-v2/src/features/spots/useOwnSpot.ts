import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Spot } from '@parkio/types';
import { MY_SPOTS_LIMIT, mySpotsQueryOptions, ownSpotQueryOptions } from '@/data/query-options/parking';

/** `unknown` only while a read that decides it is on its way. */
export type SpotOwnership = 'own' | 'notOwn' | 'unknown';

/**
 * Whether a spot is the caller's, with their own record of it. The my-spots list holds only the
 * newest spots, so a spot missing from a full list is asked for on its own; a shorter list holds
 * every spot, and a missing one is not the caller's. A failed read counts as "not own": the server
 * refuses a verify, claim or report of one's own spot, and a failing read must not take those
 * actions away from everybody else's spots.
 */
export function useOwnSpot(spotId: string | null | undefined): {
  ownership: SpotOwnership;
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

  const ownSpot = listed ?? (readAlone ? (single.data ?? null) : null);
  let ownership: SpotOwnership;
  if (!spotId || ownSpot !== null) {
    ownership = ownSpot !== null ? 'own' : 'notOwn';
  } else if (mySpots.data === undefined) {
    ownership = mySpots.isPending && mySpots.fetchStatus === 'fetching' ? 'unknown' : 'notOwn';
  } else if (readAlone) {
    ownership = single.data === undefined && single.fetchStatus === 'fetching' ? 'unknown' : 'notOwn';
  } else {
    ownership = 'notOwn';
  }
  return { ownership, ownSpot, refetch };
}
