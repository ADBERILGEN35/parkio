import { createIdempotencyKey, isParkioSdkError } from '@parkio/api-client';
import type { CreateReportRequest, CreateSpotRequest, PublicSpot, Spot, VerificationResult } from '@parkio/types';
import type { QueryClient } from '@tanstack/react-query';
import type { ParkioSdk } from '@/app/sdk';
import { parkingKeys, reportsKeys } from '@/data/keys';
import {
  applyParkingSpotUpdate,
  applyWithdrawnSpot,
  syncAfterSpotCreate,
  syncAfterSpotLifecycleMutation,
} from '@/data/parking/spotCache';
import { refetchActiveParkingSession } from '@/data/parking/sessionCache';
import { isWithdrawn } from '@/data/parking/spotWithdrawal';

/** Answers that leave open whether the command ran: a retry must be recognised as the same one. */
const UNSETTLED_KINDS = new Set(['network', 'timeout', 'server', 'rate-limit', 'cancellation']);
/** The first request with this key is still running: the retry must ask for its outcome. */
const IN_PROGRESS_CODES = new Set(['IDEMPOTENCY_REQUEST_IN_PROGRESS']);
/** Failures behind which the server may have run the command all the same. */
const LOST_ANSWER_KINDS = new Set(['network', 'timeout', 'server']);
const intentKeys = new Map<string, string>();

/**
 * One `Idempotency-Key` per user intent (spot + action), kept until the server gives a definitive
 * answer, so a retry after a lost answer replays the first command instead of running a new one.
 */
async function withIntentKey<T>(intent: string, send: (key: string) => Promise<T>): Promise<T> {
  const key = intentKeys.get(intent) ?? createIdempotencyKey();
  intentKeys.set(intent, key);
  try {
    const result = await send(key);
    intentKeys.delete(intent);
    return result;
  } catch (error) {
    const unsettled =
      isParkioSdkError(error) && (UNSETTLED_KINDS.has(error.kind) || IN_PROGRESS_CODES.has(error.code));
    if (!unsettled) intentKeys.delete(intent);
    throw error;
  }
}

/**
 * The record of a claim settles it, also when the claim's own answer was lost. A claim after the end of
 * that record is a new command: with the old key the server would only replay the first answer.
 */
export function forgetClaimIntent(spotId: string): void {
  intentKeys.delete(`claim:${spotId}`);
}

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
      withIntentKey(`verify:${spotId}:${input.result}`, (key) =>
        sdk.parkingApi.verifySpot(spotId, { result: input.result }, key),
      ),
    onSuccess: async (updated: PublicSpot) => {
      applyParkingSpotUpdate(queryClient, updated);
      await syncAfterSpotLifecycleMutation(queryClient);
    },
  };
}

export function createClaimSpotMutationOptions(
  sdk: ParkioSdk,
  queryClient: QueryClient,
  spotId: string,
) {
  return {
    mutationFn: (): Promise<PublicSpot> =>
      withIntentKey(`claim:${spotId}`, (key) => sdk.parkingApi.claimSpot(spotId, key)),
    onSuccess: async (updated: PublicSpot) => {
      applyParkingSpotUpdate(queryClient, updated);
      await syncAfterSpotLifecycleMutation(queryClient);
      // Backend claim atomically creates an ACTIVE COMMUNITY ParkingSession; the claim
      // response is still PublicSpot-only, so restore via the canonical active query
      // (same intent as mobile-v2 SpotActions — never synthesize a session from the spot).
      // The claim stands even if this read fails: the session query is marked stale instead,
      // so the next mount or focus reads it again.
      await refetchActiveParkingSession(queryClient, sdk).catch(() =>
        queryClient.invalidateQueries({ queryKey: parkingKeys.activeSession(), refetchType: 'none' }),
      );
    },
  };
}

export function createWithdrawSpotMutationOptions(
  sdk: ParkioSdk,
  queryClient: QueryClient,
  spotId: string,
  isStillSignedIn: () => boolean,
) {
  return {
    mutationFn: async (): Promise<Spot> => {
      try {
        return await sdk.parkingApi.withdrawSpot(spotId);
      } catch (error) {
        if (!isParkioSdkError(error) || !LOST_ANSWER_KINDS.has(error.kind) || !isStillSignedIn()) throw error;
        // The spot itself says whether the command arrived.
        const own = await sdk.parkingApi.getMySpot(spotId).catch(() => null);
        if (own && isWithdrawn(own)) return own;
        throw error;
      }
    },
    onSuccess: (withdrawn: Spot) => applyWithdrawnSpot(queryClient, withdrawn),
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