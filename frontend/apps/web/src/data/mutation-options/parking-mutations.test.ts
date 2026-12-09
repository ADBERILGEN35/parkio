import type { CreateSpotRequest, ParkingSessionResponse, PublicSpot, Spot } from '@parkio/types';
import { describe, expect, it, vi } from 'vitest';
import type { ParkioSdk } from '@/app/sdk';
import { parkingKeys, reportsKeys } from '@/data/keys';
import { createWebQueryClient } from '@/providers/query-client';
import { createTestQueryClient } from '@/test/utils';
import {
  createClaimSpotMutationOptions,
  createCreateSpotMutationOptions,
  createReportSpotMutationOptions,
  createVerifySpotMutationOptions,
} from './parking';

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
    const updated = await options.mutationFn({ idempotencyKey: 'claim-key-1' });
    await options.onSuccess(updated);
    expect(sdk.parkingApi.claimSpot).toHaveBeenCalledWith(spotId, 'claim-key-1');
    expect(updated.status).toBe('FILLED');
    expect(client.getQueryData<PublicSpot>(parkingKeys.spot(spotId))?.status).toBe('FILLED');
    expect(sdk.parkingApi.getActiveParkingSession).toHaveBeenCalledOnce();
    expect(client.getQueryData(parkingKeys.activeSession())).toEqual(communityActiveSession);
    // Must not invent a session from the claimed spot shape alone.
    expect(client.getQueryData(parkingKeys.activeSession())).not.toMatchObject({
      id: spotId,
    });
  });

  it('claim reads the session from the server although "no session" was cached a moment ago', async () => {
    const sdk = createSdk();
    // The application's client: an answer stays fresh for 30 s.
    const client = createWebQueryClient();
    client.setQueryData(parkingKeys.activeSession(), null);
    const options = createClaimSpotMutationOptions(sdk, client, spotId);
    await options.onSuccess(await options.mutationFn({ idempotencyKey: 'claim-key-1' }));
    expect(client.getQueryData(parkingKeys.activeSession())).toEqual(communityActiveSession);
  });

  it('claim succeeds when the session cannot be read, and leaves it to be read again', async () => {
    const sdk = createSdk();
    vi.mocked(sdk.parkingApi.getActiveParkingSession).mockRejectedValue(new Error('offline'));
    const client = createTestQueryClient();
    client.setQueryData(parkingKeys.activeSession(), null);
    const options = createClaimSpotMutationOptions(sdk, client, spotId);
    await options.onSuccess(await options.mutationFn({ idempotencyKey: 'claim-key-1' }));
    expect(client.getQueryData<PublicSpot>(parkingKeys.spot(spotId))?.status).toBe('FILLED');
    expect(client.getQueryState(parkingKeys.activeSession())?.isInvalidated).toBe(true);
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
