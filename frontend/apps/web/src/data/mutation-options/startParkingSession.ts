import { createIdempotencyKey } from '@parkio/api-client';
import type { ParkingSessionResponse, StartParkingSessionRequest } from '@parkio/types';
import type { QueryClient } from '@tanstack/react-query';
import type { ParkioSdk } from '@/app/sdk';
import { setActiveParkingSession } from '@/data/parking/sessionCache';

/**
 * Starting a parking record, apart from the other mutations in `parkingSession.ts`: it is the only
 * one that the map needs before there is a record.
 */
export function createStartParkingSessionMutationOptions(sdk: ParkioSdk, queryClient: QueryClient) {
  return {
    mutationFn: (body: StartParkingSessionRequest): Promise<ParkingSessionResponse> =>
      sdk.parkingApi.startParkingSession(body, createIdempotencyKey()),
    onSuccess: (session: ParkingSessionResponse) => {
      setActiveParkingSession(queryClient, session);
    },
  };
}
