import { createIdempotencyKey } from '@parkio/api-client';
import type { ParkingSessionResponse } from '@parkio/types';
import type { QueryClient } from '@tanstack/react-query';
import type { ParkioSdk } from '@/app/sdk';
import {
  removeFromParkingSessionHistory,
  setActiveParkingSession,
  syncAfterParkingSessionTerminal,
} from '@/data/parking/sessionCache';
import { forgetClaimIntent } from './parking';

/**
 * ParkingSession mutation options (data layer). Each factory owns its own
 * caller-scoped idempotency key and reconciles the active-session / history cache
 * on success. Higher-level flow state (geolocation, ambiguous retry) is layered
 * on top in the feature hooks — this module never bypasses the SDK.
 */

export function createCompleteParkingSessionMutationOptions(
  sdk: ParkioSdk,
  queryClient: QueryClient,
) {
  return {
    mutationFn: (sessionId: string): Promise<ParkingSessionResponse> =>
      sdk.parkingApi.completeParkingSession(sessionId, createIdempotencyKey()),
    onSuccess: async (result: ParkingSessionResponse) => {
      await syncAfterParkingSessionTerminal(queryClient, result);
    },
  };
}

export function createConfirmActiveParkingSessionMutationOptions(
  sdk: ParkioSdk,
  queryClient: QueryClient,
) {
  return {
    mutationFn: (sessionId: string): Promise<ParkingSessionResponse> =>
      sdk.parkingApi.confirmActiveParkingSession(sessionId),
    onSuccess: (session: ParkingSessionResponse) => {
      setActiveParkingSession(queryClient, session);
    },
  };
}

export function createCancelParkingSessionMutationOptions(sdk: ParkioSdk, queryClient: QueryClient) {
  return {
    mutationFn: (sessionId: string): Promise<ParkingSessionResponse> =>
      sdk.parkingApi.cancelParkingSession(sessionId, createIdempotencyKey()),
    onSuccess: async (result: ParkingSessionResponse) => {
      if (result.spotId) forgetClaimIntent(result.spotId);
      await syncAfterParkingSessionTerminal(queryClient, result);
    },
  };
}

export function createDeleteParkingSessionMutationOptions(sdk: ParkioSdk, queryClient: QueryClient) {
  return {
    mutationFn: (sessionId: string): Promise<void> =>
      sdk.parkingApi.deleteParkingSession(sessionId),
    onSuccess: (_answer: void, sessionId: string) => {
      removeFromParkingSessionHistory(queryClient, sessionId);
    },
  };
}

export function createDeleteParkingSessionHistoryMutationOptions(
  sdk: ParkioSdk,
  queryClient: QueryClient,
) {
  return {
    mutationFn: (): Promise<void> => sdk.parkingApi.deleteParkingSessionHistory(),
    onSuccess: () => {
      removeFromParkingSessionHistory(queryClient);
    },
  };
}
