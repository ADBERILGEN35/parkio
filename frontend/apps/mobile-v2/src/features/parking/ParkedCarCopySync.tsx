import { useEffect } from 'react';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import type { ParkingSessionResponse, PublicSpot } from '@parkio/types';
import { parkingKeys } from '@/data/keys';
import { keepParkedCarCopy, loadParkedCarCopy } from './parkedCarCopy';

const ACTIVE_SESSION = hashKey(parkingKeys.activeSession());

/**
 * Reads the copy of the running record when the app starts, then keeps it in step with what the app
 * knows of the record: an answer of the server, a start, an end. A cache that is emptied (sign-out)
 * says nothing about the record; the sign-out removes the copy itself.
 */
export function ParkedCarCopySync() {
  const queryClient = useQueryClient();

  useEffect(() => {
    void loadParkedCarCopy();
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'success' ||
        event.query.queryHash !== ACTIVE_SESSION
      ) {
        return;
      }
      // Told a moment later: read what is true now, not what the event was about.
      const session = queryClient.getQueryData<ParkingSessionResponse | null>(parkingKeys.activeSession());
      if (session === undefined) return;
      const spot = session?.spotId
        ? queryClient.getQueryData<PublicSpot>(parkingKeys.spot(session.spotId))
        : undefined;
      void keepParkedCarCopy(session, spot?.addressText);
    });
  }, [queryClient]);

  return null;
}
