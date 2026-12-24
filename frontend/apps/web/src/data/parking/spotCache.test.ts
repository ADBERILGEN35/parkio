import type { PublicSpot, Spot } from '@parkio/types';
import { describe, expect, it, vi } from 'vitest';
import { meKeys, parkingKeys } from '@/data/keys';
import { createTestQueryClient } from '@/test/utils';
import {
  applyParkingSpotUpdate,
  applyWithdrawnSpot,
  syncAfterSpotCreate,
  syncAfterSpotLifecycleMutation,
} from './spotCache';

vi.mock('@/lib/gamificationCache', () => ({
  invalidateGamificationQueries: vi.fn(async () => undefined),
}));

import { invalidateGamificationQueries } from '@/lib/gamificationCache';

const baseSpot: PublicSpot = {
  id: '11111111-1111-4111-8111-111111111111',
  mediaId: '22222222-2222-4222-8222-222222222222',
  latitude: 41.0,
  longitude: 29.0,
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

describe('parking spot cache ownership', () => {
  it('patches detail, nearby lists, and overlapping my-spots fields', () => {
    const client = createTestQueryClient();
    const nearbyKey = parkingKeys.nearby({ lat: 41, lng: 29, radius: 1000 });
    const owned: Spot = {
      ...baseSpot,
      ownerUserId: 'owner-1',
      confidenceScore: 1,
      verificationCount: 0,
      filledReportCount: 0,
    };
    client.setQueryData(parkingKeys.spot(baseSpot.id), baseSpot);
    client.setQueryData(nearbyKey, [baseSpot]);
    client.setQueryData(parkingKeys.mySpots(), [owned]);
    client.setQueryData(meKeys.stats(), { trustScore: 9 });

    const updated: PublicSpot = { ...baseSpot, status: 'FILLED' };
    applyParkingSpotUpdate(client, updated);

    expect(client.getQueryData(parkingKeys.spot(baseSpot.id))).toEqual(updated);
    expect(client.getQueryData<PublicSpot[]>(nearbyKey)?.[0]?.status).toBe('FILLED');
    expect(client.getQueryData<Spot[]>(parkingKeys.mySpots())?.[0]).toMatchObject({
      id: baseSpot.id,
      status: 'FILLED',
      ownerUserId: 'owner-1',
    });
    expect(client.getQueryData(meKeys.stats())).toEqual({ trustScore: 9 });
  });

  it('takes a withdrawn spot off the map, and keeps it for its owner', async () => {
    const client = createTestQueryClient();
    const { id } = baseSpot;
    const nearbyKeys = [
      parkingKeys.nearby({ lat: 41, lng: 29, radius: 1000 }),
      parkingKeys.nearby({ lat: 41, lng: 29, radius: 500 }),
    ];
    const photoKey = parkingKeys.spotMediaAccessUrl(id);
    const other: PublicSpot = { ...baseSpot, id: '33333333-3333-4333-8333-333333333333' };
    const owned: Spot = {
      ...baseSpot,
      ownerUserId: 'owner-1',
      confidenceScore: 1,
      verificationCount: 0,
      filledReportCount: 0,
      endReason: null,
    };
    client.setQueryData(parkingKeys.spot(id), { ...baseSpot, endReason: null, viewerOwnsSpot: true });
    client.setQueryData(photoKey, { accessUrl: 'https://signed.example/photo.jpg' });
    for (const key of nearbyKeys) client.setQueryData(key, [baseSpot, other]);
    client.setQueryData(parkingKeys.mySpots(), [owned, { ...owned, ...other }]);
    client.setQueryData(meKeys.stats(), { trustScore: 9 });

    // Reads that left before the withdrawal, and are answered after it, still say that the spot is live.
    let answerOldReads!: () => void;
    const answered = new Promise<void>((resolve) => (answerOldReads = resolve));
    for (const [queryKey, live] of [
      [parkingKeys.spot(id), baseSpot],
      [parkingKeys.mySpots(), [owned]],
      ...nearbyKeys.map((key) => [key, [baseSpot, other]] as const),
    ] as const) {
      client.fetchQuery({ queryKey, queryFn: () => answered.then(() => live) }).catch(() => undefined);
    }

    // The answer does not say whose spot it is.
    const answer: Spot = { ...owned, status: 'EXPIRED', endReason: 'WITHDRAWN_BY_OWNER', expiresAt: '2026-07-24T11:00:00.000Z' };
    applyWithdrawnSpot(client, answer);
    answerOldReads();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(client.getQueryData(parkingKeys.spot(id))).toEqual({ ...answer, viewerOwnsSpot: true });
    expect(client.getQueryData<Spot[]>(parkingKeys.mySpots())).toEqual([answer, { ...owned, ...other }]);
    for (const key of nearbyKeys) expect(client.getQueryData(key)).toEqual([other]);
    for (const key of [parkingKeys.spot(id), parkingKeys.mySpots(), ...nearbyKeys]) {
      expect(client.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
    }
    // The photo has not changed, and points stay as they are.
    expect(client.getQueryState(photoKey)?.isInvalidated).toBe(false);
    expect(client.getQueryState(meKeys.stats())?.isInvalidated).toBe(false);
  });

  it('invents no spot page and no list for a withdrawn spot that was not read here', () => {
    const client = createTestQueryClient();
    applyWithdrawnSpot(client, { ...baseSpot, status: 'EXPIRED', endReason: 'WITHDRAWN_BY_OWNER' } as Spot);

    expect(client.getQueryCache().getAll()).toEqual([]);
  });

  it('invalidates my-spots, nearby root, and gamification after create', async () => {
    const client = createTestQueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await syncAfterSpotCreate(client);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.mySpots() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.nearbyRoot() });
    expect(invalidateGamificationQueries).toHaveBeenCalledWith(client);
  });

  it('invalidates my-spots and gamification after verify/claim lifecycle sync', async () => {
    const client = createTestQueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await syncAfterSpotLifecycleMutation(client);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.mySpots() });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: parkingKeys.nearbyRoot() });
    expect(invalidateGamificationQueries).toHaveBeenCalledWith(client);
  });
});