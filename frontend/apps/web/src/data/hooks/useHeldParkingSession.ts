import type { ParkingSessionResponse } from '@parkio/types';
import { useQuery } from '@tanstack/react-query';
import { parkingKeys } from '@/data/keys';

/**
 * The running parking record the app has already read, or null. Never asks the server itself: the
 * shell shows it on every page, and a page view must not cost a request (D-P18).
 */
export function useHeldParkingSession(): ParkingSessionResponse | null {
  const { data } = useQuery<ParkingSessionResponse | null>({
    queryKey: parkingKeys.activeSession(),
    enabled: false,
  });
  return data?.status === 'ACTIVE' ? data : null;
}
