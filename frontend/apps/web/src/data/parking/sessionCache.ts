import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type { ParkingSessionHistoryResponse, ParkingSessionResponse } from '@parkio/types';
import type { ParkioSdk } from '@/app/sdk';
import { parkingKeys } from '@/data/keys';
import { activeParkingSessionQueryOptions } from '@/data/query-options/parking';

/**
 * Canonical cache writes for ParkingSession server state. Keeps the active-session
 * entry and terminal history in sync after mutations without duplicating the
 * key hierarchy across hooks/components.
 */

/** A read that is not answered yet can still tell the state before the last command: once cancelled, it writes nothing. */
function dropRunningRead(queryClient: QueryClient): void {
  void queryClient.cancelQueries({ queryKey: parkingKeys.activeSession() });
}

/** Set (or clear with `null`) the authoritative active-session cache entry. */
export function setActiveParkingSession(
  queryClient: QueryClient,
  session: ParkingSessionResponse | null,
): void {
  dropRunningRead(queryClient);
  queryClient.setQueryData(parkingKeys.activeSession(), session);
}

/**
 * Ask the server for the active session even when the cached answer is fresh, or a read is running that
 * left before: right after a claim, a start conflict or a terminal transition, both can be wrong.
 */
export function refetchActiveParkingSession(
  queryClient: QueryClient,
  sdk: ParkioSdk,
): Promise<ParkingSessionResponse | null> {
  dropRunningRead(queryClient);
  return queryClient.fetchQuery({ ...activeParkingSessionQueryOptions(sdk), staleTime: 0 });
}

/** Refresh terminal history after a session becomes terminal or is deleted. */
export async function invalidateParkingSessionHistory(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: parkingKeys.sessionHistoryRoot() });
}

/**
 * Takes deleted records (one, or all without an id) out of the loaded history at once, and reads the
 * history again behind it: the list never waits for that read to show what the user just did.
 */
export function removeFromParkingSessionHistory(queryClient: QueryClient, sessionId?: string): void {
  queryClient.setQueriesData<InfiniteData<ParkingSessionHistoryResponse>>(
    { queryKey: parkingKeys.sessionHistoryRoot() },
    (history) =>
      history && {
        ...history,
        pages: history.pages.map((page) => ({
          ...page,
          items: sessionId === undefined ? [] : page.items.filter((item) => item.id !== sessionId),
        })),
      },
  );
  void invalidateParkingSessionHistory(queryClient);
}

/**
 * Reads the spot a record claimed again, and the map's lists: cancelling a claim inside its undo
 * window reopens the spot (D-H3).
 */
export function refreshClaimedSpot(queryClient: QueryClient, spotId: string | null | undefined): void {
  if (!spotId) return;
  void queryClient.invalidateQueries({ queryKey: parkingKeys.spot(spotId) });
  void queryClient.invalidateQueries({ queryKey: parkingKeys.nearbyRoot() });
}

/**
 * The ended record of a request whose answer was lost, from the newest page of the history: it says
 * what cancelling did to the spot. Null when it cannot be found out.
 */
export async function readEndedParkingSession(
  sdk: ParkioSdk,
  sessionId: string,
): Promise<ParkingSessionResponse | null> {
  try {
    const { items } = await sdk.parkingApi.getParkingSessionHistory({ size: 5 });
    return items.find((item) => item.id === sessionId) ?? null;
  } catch {
    return null;
  }
}

/**
 * After a terminal transition (complete/cancel): a non-ACTIVE result proves the
 * session left the active window, so clear the active entry set-only (no stale
 * refetch race) and refresh history and the spot it claimed. An unexpected ACTIVE payload is left for the
 * caller to reconcile from server truth.
 */
export async function syncAfterParkingSessionTerminal(
  queryClient: QueryClient,
  result: ParkingSessionResponse,
): Promise<void> {
  if (result.status !== 'ACTIVE') {
    setActiveParkingSession(queryClient, null);
    refreshClaimedSpot(queryClient, result.spotId);
  }
  await invalidateParkingSessionHistory(queryClient);
}
