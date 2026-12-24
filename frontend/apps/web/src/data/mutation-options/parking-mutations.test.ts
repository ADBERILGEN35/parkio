import { ConflictError, NetworkError, ServerError, TimeoutError } from '@parkio/api-client';
import type { CreateSpotRequest, ParkingSessionResponse, PublicSpot, Spot } from '@parkio/types';
import { describe, expect, it, vi } from 'vitest';
import type { ParkioSdk } from '@/app/sdk';
import { parkingKeys, reportsKeys } from '@/data/keys';
import { WEB_QUERY_CLIENT_POLICY } from '@/providers/query-client';
import { QueryClient } from '@tanstack/react-query';
import { apiErrorBody } from '@/test/server';
import { createTestQueryClient } from '@/test/utils';
import {
  createClaimSpotMutationOptions,
  createCreateSpotMutationOptions,
  createReportSpotMutationOptions,
  createVerifySpotMutationOptions,
  createWithdrawSpotMutationOptions,
} from './parking';
import { createCancelParkingSessionMutationOptions } from './parkingSession';

vi.mock('@/lib/gamificationCache', () => ({
  invalidateGamificationQueries: vi.fn(async () => undefined),
}));

const spotId = '11111111-1111-4111-8111-111111111111';

const publicSpot: PublicSpot = {
  id: spotId,
  mediaId: '22222222-2222-4222-8222-222222222222',
  latitude: 41,
  longitude: 29,
  addressText: null,
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  expiresAt: '2026-07-24T12:00:00.000Z',
  createdAt: '2026-07-24T10:00:00.000Z',
  updatedAt: '2026-07-24T10:00:00.000Z',
};

const communityActiveSession: ParkingSessionResponse = {
  id: '33333333-3333-4333-8333-333333333333',
  status: 'ACTIVE',
  parkingSource: 'COMMUNITY',
  startedAt: '2026-07-24T11:00:00.000Z',
  endedAt: null,
  latitude: 41,
  longitude: 29,
  estimatedFee: null,
          lastConfirmedAt: '2026-07-25T10:00:00.000Z',
          completionType: null,
};

function createSdk(): ParkioSdk {
  return {
    parkingApi: {
      verifySpot: vi.fn(async () => ({ ...publicSpot, status: 'VERIFIED' })),
      claimSpot: vi.fn(async () => ({ ...publicSpot, status: 'FILLED' })),
      createParkingSpot: vi.fn(async () => ({ ...publicSpot, ownerUserId: 'o1' }) as Spot),
      getActiveParkingSession: vi.fn(async () => communityActiveSession),
    },
    moderationApi: {
      createReport: vi.fn(async () => ({ id: 'r1' })),
    },
  } as unknown as ParkioSdk;
}

describe('parking mutation options', () => {
  it('verify writes the spot into detail/nearby caches and refreshes my-spots', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    const nearbyKey = parkingKeys.nearby({ lat: 41, lng: 29 });
    client.setQueryData(nearbyKey, [publicSpot]);
    const options = createVerifySpotMutationOptions(sdk, client, spotId);
    const updated = await options.mutationFn({ result: 'AVAILABLE' });
    await options.onSuccess(updated);
    expect(sdk.parkingApi.verifySpot).toHaveBeenCalledOnce();
    expect(client.getQueryData(parkingKeys.spot(spotId))).toEqual(updated);
    expect(client.getQueryData<PublicSpot[]>(nearbyKey)?.[0]).toEqual(updated);
    expect(sdk.parkingApi.getActiveParkingSession).not.toHaveBeenCalled();
  });

  it('claim patches caches with FILLED status and reconciles ACTIVE COMMUNITY session', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    client.setQueryData(parkingKeys.spot(spotId), publicSpot);
    client.setQueryData(parkingKeys.activeSession(), null);
    const options = createClaimSpotMutationOptions(sdk, client, spotId);
    const updated = await options.mutationFn();
    await options.onSuccess(updated);
    expect(updated.status).toBe('FILLED');
    expect(client.getQueryData<PublicSpot>(parkingKeys.spot(spotId))?.status).toBe('FILLED');
    expect(sdk.parkingApi.getActiveParkingSession).toHaveBeenCalledOnce();
    expect(client.getQueryData(parkingKeys.activeSession())).toEqual(communityActiveSession);
    // Must not invent a session from the claimed spot shape alone.
    expect(client.getQueryData(parkingKeys.activeSession())).not.toMatchObject({
      id: spotId,
    });
  });

  it('claim asks the server for the session even when "no session" was cached seconds ago', async () => {
    const sdk = createSdk();
    // The app's real defaults: a 30 s staleTime makes a fresh cached `null` count as an answer.
    const client = new QueryClient({ defaultOptions: WEB_QUERY_CLIENT_POLICY });
    client.setQueryData(parkingKeys.activeSession(), null);

    const options = createClaimSpotMutationOptions(sdk, client, spotId);
    await options.onSuccess(await options.mutationFn());

    expect(sdk.parkingApi.getActiveParkingSession).toHaveBeenCalledOnce();
    expect(client.getQueryData(parkingKeys.activeSession())).toEqual(communityActiveSession);
    client.clear();
  });

  it('claim asks anew when a read of the session that left before it is not answered yet', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    const queryKey = parkingKeys.activeSession();
    let answerOldRead!: () => void;
    const answered = new Promise<void>((resolve) => (answerOldRead = resolve));
    client.fetchQuery({ queryKey, queryFn: () => answered.then(() => null) }).catch(() => undefined);

    const claimed = createClaimSpotMutationOptions(sdk, client, spotId).onSuccess(publicSpot);
    await new Promise((resolve) => setTimeout(resolve, 0));
    answerOldRead();
    await claimed;

    expect(client.getQueryData(queryKey)).toEqual(communityActiveSession);
  });

  it('claim retries an unanswered attempt with the same key and a new claim with a new one', async () => {
    const sdk = createSdk();
    const claimSpot = vi.mocked(sdk.parkingApi.claimSpot);
    claimSpot.mockRejectedValueOnce(new NetworkError());
    const options = createClaimSpotMutationOptions(sdk, createTestQueryClient(), spotId);

    await expect(options.mutationFn()).rejects.toBeInstanceOf(NetworkError);
    await options.mutationFn();
    await options.mutationFn();

    const keys = claimSpot.mock.calls.map((call) => call[1]);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('claims again after an undo with a new key, although the first answer was lost (RVW-3)', async () => {
    const sdk = createSdk();
    const claimSpot = vi.mocked(sdk.parkingApi.claimSpot);
    claimSpot.mockRejectedValueOnce(new TimeoutError());
    const client = createTestQueryClient();
    const claim = createClaimSpotMutationOptions(sdk, client, spotId);
    const undo = createCancelParkingSessionMutationOptions(sdk, client);
    const undone = { ...communityActiveSession, status: 'CANCELLED' as const };

    await expect(claim.mutationFn()).rejects.toBeInstanceOf(TimeoutError);
    // The end of another record leaves the open question of this spot alone.
    await undo.onSuccess({ ...undone, spotId: 'another-spot' });
    await expect(claim.mutationFn()).resolves.toBeDefined();
    claimSpot.mockRejectedValueOnce(new TimeoutError());
    await expect(claim.mutationFn()).rejects.toBeInstanceOf(TimeoutError);
    await undo.onSuccess({ ...undone, spotId });
    await claim.mutationFn();

    const keys = claimSpot.mock.calls.map((call) => call[1]);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[2]);
  });

  it('claim keeps its key while the first request with it is still running', async () => {
    const sdk = createSdk();
    const claimSpot = vi.mocked(sdk.parkingApi.claimSpot);
    claimSpot.mockRejectedValueOnce(
      new ConflictError(apiErrorBody('IDEMPOTENCY_REQUEST_IN_PROGRESS', 'Request in progress')),
    );
    const options = createClaimSpotMutationOptions(sdk, createTestQueryClient(), spotId);

    await expect(options.mutationFn()).rejects.toBeInstanceOf(ConflictError);
    await options.mutationFn();

    const keys = claimSpot.mock.calls.map((call) => call[1]);
    expect(keys[1]).toBe(keys[0]);
  });

  it('verify takes a new key after a definitive refusal', async () => {
    const sdk = createSdk();
    const verifySpot = vi.mocked(sdk.parkingApi.verifySpot);
    verifySpot.mockRejectedValueOnce(
      new ConflictError(apiErrorBody('ALREADY_VERIFIED', 'Already verified')),
    );
    const options = createVerifySpotMutationOptions(sdk, createTestQueryClient(), spotId);

    await expect(options.mutationFn({ result: 'AVAILABLE' })).rejects.toBeInstanceOf(ConflictError);
    await options.mutationFn({ result: 'AVAILABLE' });

    const keys = verifySpot.mock.calls.map((call) => call[2]);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('keeps a successful claim when the session read after it fails', async () => {
    const sdk = createSdk();
    vi.mocked(sdk.parkingApi.getActiveParkingSession).mockRejectedValueOnce(new NetworkError());
    const client = createTestQueryClient();
    client.setQueryData(parkingKeys.activeSession(), null);
    const options = createClaimSpotMutationOptions(sdk, client, spotId);

    const updated = await options.mutationFn();
    await expect(options.onSuccess(updated)).resolves.not.toThrow();

    expect(client.getQueryData<PublicSpot>(parkingKeys.spot(spotId))?.status).toBe('FILLED');
    expect(client.getQueryState(parkingKeys.activeSession())?.isInvalidated).toBe(true);
  });

  describe('withdrawing a spot', () => {
    const own = { ...publicSpot, ownerUserId: 'o1', endReason: null } as Spot;
    const taken = { ...own, status: 'EXPIRED', endReason: 'WITHDRAWN_BY_OWNER' } as Spot;
    const body = apiErrorBody('SERVICE_UNAVAILABLE', 'Down');

    function withdrawal(first: () => Promise<Spot>, own: () => Promise<Spot>, isStillSignedIn = () => true) {
      const withdrawSpot = vi.fn(first);
      const getMySpot = vi.fn(own);
      const sdk = { parkingApi: { withdrawSpot, getMySpot } } as unknown as ParkioSdk;
      const { mutationFn } = createWithdrawSpotMutationOptions(sdk, createTestQueryClient(), spotId, isStillSignedIn);
      return { withdrawSpot, getMySpot, run: mutationFn };
    }

    it.each([
      ['the connection broke', new NetworkError('offline')],
      ['no answer came in time', new TimeoutError('timed out')],
      ['the server failed', new ServerError(503, body)],
    ])('asks the spot itself what happened when %s, and never sends it twice', async (_, lost) => {
      const arrived = withdrawal(() => Promise.reject(lost), async () => taken);
      await expect(arrived.run()).resolves.toEqual(taken);
      expect(arrived.getMySpot).toHaveBeenCalledExactlyOnceWith(spotId);
      expect(arrived.withdrawSpot).toHaveBeenCalledOnce();

      const stillOpen = withdrawal(() => Promise.reject(lost), async () => own);
      await expect(stillOpen.run()).rejects.toBe(lost);
      expect(stillOpen.withdrawSpot).toHaveBeenCalledOnce();

      // The first failure is the one to tell, not the one of asking.
      const unreadable = withdrawal(() => Promise.reject(lost), () => Promise.reject(new NetworkError('again')));
      await expect(unreadable.run()).rejects.toBe(lost);
    });

    it('takes a refusal as the answer, and asks nothing in another account’s name', async () => {
      const refusal = new ConflictError(apiErrorBody('SPOT_NOT_WITHDRAWABLE', 'Over'));
      const refused = withdrawal(() => Promise.reject(refusal), async () => taken);
      await expect(refused.run()).rejects.toBe(refusal);
      expect(refused.getMySpot).not.toHaveBeenCalled();

      const lost = new NetworkError('offline');
      const signedOut = withdrawal(() => Promise.reject(lost), async () => taken, () => false);
      await expect(signedOut.run()).rejects.toBe(lost);
      expect(signedOut.getMySpot).not.toHaveBeenCalled();
    });
  });

  it('create invalidates my-spots and nearby roots', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const options = createCreateSpotMutationOptions(sdk, client);
    const body = { mediaId: publicSpot.mediaId } as CreateSpotRequest;
    await options.mutationFn({ body, idempotencyKey: 'draft-key-1' });
    await options.onSuccess();
    expect(sdk.parkingApi.createParkingSpot).toHaveBeenCalledOnce();
    expect(sdk.parkingApi.createParkingSpot).toHaveBeenCalledWith(body, 'draft-key-1');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.mySpots() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.nearbyRoot() });
  });

  it('report invalidates the reports list key', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const options = createReportSpotMutationOptions(sdk, client, spotId);
    await options.mutationFn({ reason: 'SPAM_BEHAVIOR', description: null });
    await options.onSuccess();
    expect(sdk.moderationApi.createReport).toHaveBeenCalledWith(
      expect.objectContaining({ targetType: 'PARKING_SPOT', targetId: spotId }),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: reportsKeys.all });
  });
});
