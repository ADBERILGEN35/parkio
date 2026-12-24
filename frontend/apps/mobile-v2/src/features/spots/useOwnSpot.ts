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
 *
 * `viewerOwnsSpot` is the spot answer's own say: `false` settles it without a read, `true` makes it
 * the caller's before the reads answer (they still load the owner's record). Null, from a request
 * without a user or an older answer, and absent (an older server) find out as above.
 */
export function useOwnSpot(
  spotId: string | null | undefined,
  viewerOwnsSpot?: boolean | null,
): {
  ownership: SpotOwnership;
  /**
   * Nothing has said yet whose it is, or only a list that is being read again: it may be older than
   * the spot. What is offered for other people's spots goes by `ownership` and does not wait for it.
   */
  undecided: boolean;
  ownSpot: Spot | null;
  refetch: () => void;
} {
  const notOwnBySpot = viewerOwnsSpot === false;
  const ownBySpot = viewerOwnsSpot === true;
  const mySpots = useQuery({ ...mySpotsQueryOptions(), staleTime: 30_000, enabled: !notOwnBySpot });
  const listed =
    spotId && !notOwnBySpot
      ? (mySpots.data?.find((candidate) => candidate.id === spotId) ?? null)
      : null;
  const listIsCapped = (mySpots.data?.length ?? 0) >= MY_SPOTS_LIMIT;
  const readAlone =
    Boolean(spotId) &&
    !notOwnBySpot &&
    mySpots.data !== undefined &&
    listed === null &&
    (listIsCapped || ownBySpot);
  const single = useQuery({
    ...ownSpotQueryOptions(spotId ?? ''),
    enabled: readAlone,
    staleTime: 30_000,
  });
  const refetchList = mySpots.refetch;
  const refetchSingle = single.refetch;
  const refetch = useCallback(() => {
    if (notOwnBySpot) return;
    void refetchList();
    if (readAlone) void refetchSingle();
  }, [notOwnBySpot, readAlone, refetchList, refetchSingle]);

  const ownSpot = listed ?? (readAlone ? (single.data ?? null) : null);
  let ownership: SpotOwnership;
  let listReadAgain = false;
  if (notOwnBySpot) {
    ownership = 'notOwn';
  } else if (ownBySpot) {
    ownership = 'own';
  } else if (!spotId || ownSpot !== null) {
    ownership = ownSpot !== null ? 'own' : 'notOwn';
  } else if (mySpots.data === undefined) {
    ownership = mySpots.isPending && mySpots.fetchStatus === 'fetching' ? 'unknown' : 'notOwn';
  } else if (readAlone) {
    ownership = single.data === undefined && single.fetchStatus === 'fetching' ? 'unknown' : 'notOwn';
  } else {
    ownership = 'notOwn';
    listReadAgain = mySpots.isFetching;
  }
  return { ownership, undecided: ownership === 'unknown' || listReadAgain, ownSpot, refetch };
}
