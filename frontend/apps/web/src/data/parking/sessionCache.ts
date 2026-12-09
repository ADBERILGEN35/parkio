import type { QueryClient } from '@tanstack/react-query';
import type { ParkingSessionResponse } from '@parkio/types';
import type { ParkioSdk } from '@/app/sdk';
import { parkingKeys } from '@/data/keys';
import { activeParkingSessionQueryOptions } from '@/data/query-options/parking';

/**
 * Canonical cache writes for ParkingSession server state. Keeps the active-session
 * entry and terminal history in sync after mutations without duplicating the
 * key hierarchy across hooks/components.
 */

/** Set (or clear with `null`) the authoritative active-session cache entry. */
export function setActiveParkingSession(
  queryClient: QueryClient,
  session: ParkingSessionResponse | null,
): void {
  queryClient.setQueryData(parkingKeys.activeSession(), session);
}

/**
 * Ask the server for the active session even when the cached answer is fresh: right after a
 * claim, a start conflict or a terminal transition, a "no session" read from seconds ago is wrong.
 */
export function refetchActiveParkingSession(
  queryClient: QueryClient,
  sdk: ParkioSdk,
): Promise<ParkingSessionResponse | null> {
  return queryClient.fetchQuery({ ...activeParkingSessionQueryOptions(sdk), staleTime: 0 });
}

/** Refresh terminal history after a session becomes terminal or is deleted. */
export async function invalidateParkingSessionHistory(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: parkingKeys.sessionHistoryRoot() });
}

/**
 * After a terminal transition (complete/cancel): a non-ACTIVE result proves the
 * session left the active window, so clear the active entry set-only (no stale
 * refetch race) and refresh history. An unexpected ACTIVE payload is left for the
 * caller to reconcile from server truth.
 */
export async function syncAfterParkingSessionTerminal(
  queryClient: QueryClient,
  result: ParkingSessionResponse,
): Promise<void> {
  if (result.status !== 'ACTIVE') {
    setActiveParkingSession(queryClient, null);
  }
  await invalidateParkingSessionHistory(queryClient);
}
