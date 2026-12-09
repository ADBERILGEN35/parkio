import { createIdempotencyKey } from '@parkio/api-client';
import type { CreateReportRequest, CreateSpotRequest, PublicSpot, Spot, VerificationResult } from '@parkio/types';
import type { QueryClient } from '@tanstack/react-query';
import type { ParkioSdk } from '@/app/sdk';
import { parkingKeys, reportsKeys } from '@/data/keys';
import {
  applyParkingSpotUpdate,
  syncAfterSpotCreate,
  syncAfterSpotLifecycleMutation,
} from '@/data/parking/spotCache';
import { freshActiveParkingSessionQueryOptions } from '@/data/query-options/parking';

export type VerifySpotMutationInput = {
  result: VerificationResult;
};

export type ReportSpotMutationInput = Pick<CreateReportRequest, 'reason' | 'description'>;

export function createVerifySpotMutationOptions(
  sdk: ParkioSdk,
  queryClient: QueryClient,
  spotId: string,
) {
  return {
    mutationFn: (input: VerifySpotMutationInput): Promise<PublicSpot> =>
      sdk.parkingApi.verifySpot(spotId, { result: input.result }, createIdempotencyKey()),
    onSuccess: async (updated: PublicSpot) => {
      applyParkingSpotUpdate(queryClient, updated);
      await syncAfterSpotLifecycleMutation(queryClient);
    },
  };
}

export type ClaimSpotMutationInput = {
  /**
   * Owned by the caller for all its attempts at this claim: when an answer is lost, the retry is
   * replayed by the server instead of refused as a second claim of a spot this user already filled.
   */
  idempotencyKey: string;
};

export function createClaimSpotMutationOptions(
  sdk: ParkioSdk,
  queryClient: QueryClient,
  spotId: string,
) {
  return {
    mutationFn: ({ idempotencyKey }: ClaimSpotMutationInput): Promise<PublicSpot> =>
      sdk.parkingApi.claimSpot(spotId, idempotencyKey),
    onSuccess: async (updated: PublicSpot) => {
      applyParkingSpotUpdate(queryClient, updated);
      await syncAfterSpotLifecycleMutation(queryClient);
      // Backend claim atomically creates an ACTIVE COMMUNITY ParkingSession; the claim
      // response is still PublicSpot-only, so restore via the canonical active query
      // (same intent as mobile-v2 SpotActions — never synthesize a session from the spot).
      // The claim stands whatever this read answers: a failure only leaves the session to be
      // read again by whoever shows it next.
      await queryClient.fetchQuery(freshActiveParkingSessionQueryOptions(sdk)).catch(() =>
        queryClient.invalidateQueries({ queryKey: parkingKeys.activeSession(), refetchType: 'none' }),
      );
    },
  };
}

export type CreateSpotMutationInput = {
  body: CreateSpotRequest;
  /** Owned by the draft: a retry of the same request must reuse it, or a lost response duplicates the spot (#676). */
  idempotencyKey: string;
};

export function createCreateSpotMutationOptions(sdk: ParkioSdk, queryClient: QueryClient) {
  return {
    mutationFn: ({ body, idempotencyKey }: CreateSpotMutationInput): Promise<Spot> =>
      sdk.parkingApi.createParkingSpot(body, idempotencyKey),
    onSuccess: async () => {
      await syncAfterSpotCreate(queryClient);
    },
  };
}

export function createReportSpotMutationOptions(
  sdk: ParkioSdk,
  queryClient: QueryClient,
  spotId: string,
) {
  return {
    mutationFn: (input: ReportSpotMutationInput) =>
      sdk.moderationApi.createReport({
        targetType: 'PARKING_SPOT',
        targetId: spotId,
        reason: input.reason,
        description: input.description,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: reportsKeys.all });
    },
  };
}