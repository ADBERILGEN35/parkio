import type { QueryClient } from '@tanstack/react-query';
import type { PublicSpot, Spot } from '@parkio/types';
import { parkingKeys } from '@/data/keys';
import { invalidateGamificationQueries } from '@/lib/gamificationCache';

/**
 * Canonical cache write after verify/claim (and any mutation that returns the
 * authoritative PublicSpot). Patches detail + nearby lists in place, and mirrors
 * overlapping fields onto my-spots entries when present.
 */
export function applyParkingSpotUpdate(queryClient: QueryClient, updated: PublicSpot): void {
  queryClient.setQueryData(parkingKeys.spot(updated.id), updated);
  queryClient.setQueriesData<PublicSpot[]>({ queryKey: parkingKeys.nearbyRoot() }, (current) =>
    current?.map((item) => (item.id === updated.id ? updated : item)),
  );
  queryClient.setQueryData<Spot[]>(parkingKeys.mySpots(), (current) =>
    current?.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)),
  );
}

/**
 * After its owner took a spot back. For everybody else it is gone at once, so it leaves the map's lists
 * here too: its owner would otherwise still meet it on the map until the next read. Points stay as they are.
 */
export function applyWithdrawnSpot(queryClient: QueryClient, withdrawn: Spot): void {
  // A read that left before the command still says that the spot is live: once cancelled, it writes nothing.
  void queryClient.cancelQueries({ queryKey: parkingKeys.spot(withdrawn.id), exact: true });
  void queryClient.cancelQueries({ queryKey: parkingKeys.mySpots() });
  void queryClient.cancelQueries({ queryKey: parkingKeys.nearbyRoot() });
  // Merged: this answer does not say whose spot it is (`viewerOwnsSpot`).
  queryClient.setQueryData<PublicSpot>(
    parkingKeys.spot(withdrawn.id),
    (current) => current && { ...current, ...withdrawn },
  );
  queryClient.setQueryData<Spot[]>(parkingKeys.mySpots(), (current) =>
    current?.map((item) => (item.id === withdrawn.id ? { ...item, ...withdrawn } : item)),
  );
  queryClient.setQueriesData<PublicSpot[]>({ queryKey: parkingKeys.nearbyRoot() }, (current) =>
    current?.filter((item) => item.id !== withdrawn.id),
  );
  refreshOwnSpot(queryClient, withdrawn.id);
}

/** Reads an own spot and the lists that show it again. Not its photo, which has a link of its own. */
export function refreshOwnSpot(queryClient: QueryClient, spotId: string): void {
  void queryClient.invalidateQueries({ queryKey: parkingKeys.spot(spotId), exact: true });
  void queryClient.invalidateQueries({ queryKey: parkingKeys.mySpots() });
  void queryClient.invalidateQueries({ queryKey: parkingKeys.nearbyRoot() });
}

/**
 * After create: membership of my-spots / nearby changed, and gamification events
 * land asynchronously — invalidate rather than inventing optimistic list rows.
 */
export async function syncAfterSpotCreate(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: parkingKeys.mySpots() });
  await queryClient.invalidateQueries({ queryKey: parkingKeys.nearbyRoot() });
  await invalidateGamificationQueries(queryClient);
}

/**
 * After verify/claim: entity is already patched; my-spots membership / owner
 * metrics and gamification views need a targeted refresh.
 */
export async function syncAfterSpotLifecycleMutation(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: parkingKeys.mySpots() });
  await invalidateGamificationQueries(queryClient);
}