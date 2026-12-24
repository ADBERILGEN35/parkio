import { skipToken, useQuery, type QueryClient } from '@tanstack/react-query';
import { parkingKeys } from '@/data/keys';

export interface PlaceJustLeft {
  latitude: number;
  longitude: number;
  /** When the driver pressed the button that says so. */
  leftAt: number;
}

/** After this the place is most likely taken again, and the driver far away. */
export const PLACE_JUST_LEFT_MS = 5 * 60_000;

/** A photo that comes later than this most likely shows another place. */
const PHOTO_WAIT_MS = 30 * 60_000;

/**
 * Where the driver was parked until a moment ago. It stays in this tab's memory until a share takes it as its
 * pin: never in an address, a log or a storage. Under `sessionsRoot()`: it goes with the account's other data
 * at sign-out.
 */
const JUST_LEFT = [...parkingKeys.sessionsRoot(), 'just-left'] as const;

/** Does nothing when the parking ended so late that the offer is over already. */
export function rememberPlaceJustLeft(queryClient: QueryClient, place: PlaceJustLeft): void {
  if (Date.now() - place.leftAt < PLACE_JUST_LEFT_MS) queryClient.setQueryData(JUST_LEFT, place);
}

export function forgetPlaceJustLeft(queryClient: QueryClient): void {
  queryClient.setQueryData(JUST_LEFT, null);
}

export function usePlaceJustLeft(): PlaceJustLeft | null {
  return useQuery<PlaceJustLeft | null>({ queryKey: JUST_LEFT, queryFn: skipToken }).data ?? null;
}

/** Too long ago for a photo that is taken now. */
export const leftLongAgo = (leftAt: number) => Date.now() - leftAt >= PHOTO_WAIT_MS;

/** For the share that starts with it. The page may open after the offer's time is over. */
export function placeForShare(queryClient: QueryClient): PlaceJustLeft | null {
  const place = queryClient.getQueryData<PlaceJustLeft | null>(JUST_LEFT);
  return place && !leftLongAgo(place.leftAt) ? place : null;
}
