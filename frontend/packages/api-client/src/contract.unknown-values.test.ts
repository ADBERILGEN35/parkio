import { isCommunityWarning } from '@parkio/types';
import { http, HttpResponse, type JsonBodyType } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './client';
import { ContractValidationError } from './errors';
import { createParkingApi } from './parking';
import type { ObservabilityPorts } from './observability';
import { createPlacesApi } from './places';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function client() {
  return createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() });
}

function serve(method: 'get' | 'post', path: string, body: JsonBodyType) {
  server.use(http[method](`${BASE}${path}`, () => HttpResponse.json(body)));
}

const FACILITY_A = '00000000-0000-4000-8000-00000000000a';
const FACILITY_B = '00000000-0000-4000-8000-00000000000b';

const session = {
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'COMPLETED',
  parkingSource: 'MANUAL',
  startedAt: '2026-07-21T09:00:00Z',
  endedAt: '2026-07-21T11:15:00Z',
  latitude: 41.0082,
  longitude: 28.9784,
  estimatedFee: '125.50',
  lastConfirmedAt: '2026-07-21T09:00:00Z',
  completionType: 'MANUAL',
};

const candidate = (id: string, overrides: Record<string, unknown> = {}) => ({
  id: `municipal:${id}`,
  channel: 'MUNICIPAL_FACILITY',
  refId: id,
  title: 'Katlı Otopark',
  latitude: 38.4505,
  longitude: 27.2005,
  distanceMeters: 80,
  availability: { kind: 'MUNICIPAL', freshness: 'LIVE', availableSpaces: 12 },
  baselineOrder: 0,
  reasons: [{ code: 'CLOSE_TO_DESTINATION' }],
  ...overrides,
});

const recommendation = (overrides: Record<string, unknown> = {}) => ({
  destination: { label: 'Forum Bornova', latitude: 38.45, longitude: 27.2, source: 'GEOCODING' },
  generatedAt: '2026-08-06T12:00:00Z',
  partial: false,
  inventoryStatus: { community: 'EMPTY', municipal: 'AVAILABLE' },
  candidates: [candidate(FACILITY_A)],
  ...overrides,
});

/**
 * A server release can add an enum member before installed apps know it. One unknown value must
 * not fail a whole list or answer: the item that carries it is left out, or a display-only field
 * reads as a value the apps already handle. Identifiers, coordinates and amounts stay strict.
 */
describe('responses with an enum value this build does not know', () => {
  it('leaves out a favourite of an unknown kind and keeps the others', async () => {
    serve('get', '/places/favourites/parking', {
      items: [
        { id: FACILITY_A, targetKind: 'MUNICIPAL_FACILITY', targetId: FACILITY_A, createdAt: '2026-08-01T10:00:00Z' },
        { id: FACILITY_B, targetKind: 'COMMUNITY_SPOT', targetId: FACILITY_B, createdAt: '2026-08-01T11:00:00Z' },
      ],
    });

    const items = await createPlacesApi(client()).listFavouriteParking();

    expect(items.map((item) => item.targetId)).toEqual([FACILITY_A]);
  });

  it('leaves out a recent parking entry or saved place of an unknown kind', async () => {
    serve('get', '/places/recents/parking', {
      items: [
        { id: FACILITY_A, targetKind: 'ROADSIDE_SEGMENT', targetId: FACILITY_A, firstUsedAt: '2026-08-01T10:00:00Z', lastUsedAt: '2026-08-01T10:00:00Z', useCount: 1 },
        { id: FACILITY_B, targetKind: 'MUNICIPAL_FACILITY', targetId: FACILITY_B, firstUsedAt: '2026-08-01T10:00:00Z', lastUsedAt: '2026-08-01T10:00:00Z', useCount: 2 },
      ],
    });
    const place = (id: string, kind: string) => ({
      id,
      kind,
      label: 'Ev',
      latitude: 38.4,
      longitude: 27.1,
      source: 'MAP_PIN',
      createdAt: '2026-08-01T10:00:00Z',
      updatedAt: '2026-08-01T10:00:00Z',
    });
    serve('get', '/places/saved', { items: [place(FACILITY_A, 'HOME'), place(FACILITY_B, 'SCHOOL')] });

    const places = createPlacesApi(client());

    expect((await places.listRecentParking()).map((item) => item.targetId)).toEqual([FACILITY_B]);
    expect((await places.listSavedPlaces()).map((item) => item.id)).toEqual([FACILITY_A]);
  });

  it('still rejects a list item with a malformed identifier', async () => {
    serve('get', '/places/favourites/parking', {
      items: [
        { id: FACILITY_A, targetKind: 'MUNICIPAL_FACILITY', targetId: FACILITY_A, createdAt: '2026-08-01T10:00:00Z' },
        { id: 'not-a-uuid', targetKind: 'COMMUNITY_SPOT', targetId: FACILITY_B, createdAt: '2026-08-01T11:00:00Z' },
      ],
    });

    await expect(createPlacesApi(client()).listFavouriteParking()).rejects.toBeInstanceOf(
      ContractValidationError,
    );
  });

  it('keeps a recommendation whose reason, ranking or freshness value is new', async () => {
    serve(
      'post',
      '/parking/recommendations',
      recommendation({
        rankingVersion: 'DETERMINISTIC_V2',
        rankingStatus: 'SHADOW',
        inventoryStatus: { community: 'PAUSED', municipal: 'AVAILABLE' },
        warnings: [{ code: 'FULL' }, { code: 'INVENTORY_DEGRADED' }],
        candidates: [
          candidate(FACILITY_A, {
            reasons: [{ code: 'FULL' }, { code: 'CLOSE_TO_DESTINATION' }],
            availability: { kind: 'MUNICIPAL', freshness: 'PREDICTED', availableSpaces: 12 },
          }),
          candidate(FACILITY_B, { channel: 'ROADSIDE_SEGMENT' }),
        ],
      }),
    );

    const result = await createParkingApi(client()).recommendParking({
      destination: { label: 'Forum Bornova', latitude: 38.45, longitude: 27.2 },
    });

    expect(result.rankingVersion).toBeNull();
    expect(result.rankingStatus).toBeNull();
    expect(result.inventoryStatus).toEqual({ community: 'DEGRADED', municipal: 'AVAILABLE' });
    expect(result.warnings).toEqual([{ code: 'INVENTORY_DEGRADED' }]);
    expect(result.candidates.map((c) => c.refId)).toEqual([FACILITY_A]);
    expect(result.candidates[0]?.reasons).toEqual([{ code: 'CLOSE_TO_DESTINATION' }]);
    expect(result.candidates[0]?.availability?.freshness).toBe('UNAVAILABLE');
  });

  it('still rejects a recommendation with an out-of-range coordinate', async () => {
    serve(
      'post',
      '/parking/recommendations',
      recommendation({ candidates: [candidate(FACILITY_A, { latitude: 123 })] }),
    );

    await expect(
      createParkingApi(client()).recommendParking({
        destination: { label: 'Forum Bornova', latitude: 38.45, longitude: 27.2 },
      }),
    ).rejects.toBeInstanceOf(ContractValidationError);
  });

  it('shows an active session started from a source this build does not know', async () => {
    serve('get', '/parking/sessions/active', {
      ...session,
      status: 'ACTIVE',
      endedAt: null,
      completionType: null,
      parkingSource: 'VALET',
    });

    const active = await createParkingApi(client()).getActiveParkingSession();

    expect(active).toMatchObject({ id: session.id, status: 'ACTIVE', parkingSource: 'MANUAL' });
  });

  it('keeps the history list when one session has a new status, source or completion type', async () => {
    const other = '00000000-0000-4000-8000-0000000000c1';
    const third = '00000000-0000-4000-8000-0000000000c2';
    serve('get', '/parking/sessions/history', {
      items: [
        { ...session, parkingSource: 'VALET', completionType: 'EXPIRED' },
        { ...session, id: other, status: 'ARCHIVED' },
        { ...session, id: third },
      ],
      nextCursor: null,
    });

    const history = await createParkingApi(client()).getParkingSessionHistory({ size: 20 });

    expect(history.items.map((item) => item.id)).toEqual([session.id, third]);
    expect(history.items[0]).toMatchObject({ parkingSource: 'MANUAL', completionType: null });
  });

  it('reads a claim-undo result it does not know as no result and keeps the record', async () => {
    const spotId = '00000000-0000-4000-8000-0000000000d1';
    const other = '00000000-0000-4000-8000-0000000000d2';
    const claim = { ...session, status: 'CANCELLED', parkingSource: 'COMMUNITY', estimatedFee: null, spotId };
    serve('post', `/parking/sessions/${session.id}/cancel`, {
      ...claim,
      claimUndoableUntil: null,
      claimUndoResult: 'SPOT_HANDED_OVER',
    });
    serve('get', '/parking/sessions/history', {
      items: [
        { ...claim, claimUndoResult: 'SPOT_REOPENED' },
        { ...claim, id: other, claimUndoResult: 'SPOT_HANDED_OVER' },
      ],
      nextCursor: null,
    });
    const parking = createParkingApi(client());

    const cancelled = await parking.cancelParkingSession(session.id, 'cancel-key-1');
    const history = await parking.getParkingSessionHistory({ size: 20 });

    expect(cancelled).toMatchObject({ id: session.id, status: 'CANCELLED', spotId, claimUndoResult: null });
    expect(history.items.map((item) => [item.id, item.spotId, item.claimUndoResult])).toEqual([
      [session.id, spotId, 'SPOT_REOPENED'],
      [other, spotId, null],
    ]);
  });

  it('passes a community warning it does not know through as it is, keeping every spot', async () => {
    const spot = (id: string, communityWarning?: string | null) => ({
      id,
      mediaId: FACILITY_B,
      latitude: 38.45,
      longitude: 27.2,
      addressText: null,
      description: null,
      manualLocationEdited: false,
      suitableVehicleTypes: ['SEDAN'],
      parkingContext: 'STREET_PARKING',
      legalStatus: 'LEGAL',
      violationReasons: [],
      status: 'SUSPICIOUS',
      expiresAt: '2026-08-06T12:20:00Z',
      createdAt: '2026-08-06T12:00:00Z',
      updatedAt: '2026-08-06T12:00:00Z',
      ...(communityWarning === undefined ? {} : { communityWarning }),
    });
    serve('get', '/parking/spots/nearby', [
      spot(FACILITY_A, 'CROWDED'),
      spot(FACILITY_B, 'MAYBE_TAKEN'),
      spot(session.id, null),
      spot('00000000-0000-4000-8000-0000000000c3'),
    ]);
    serve('get', `/parking/spots/${FACILITY_A}`, spot(FACILITY_A, 'CROWDED'));
    const parking = createParkingApi(client());

    const nearby = await parking.getNearbySpots({ lat: 38.45, lng: 27.2 });
    const detail = await parking.getSpot(FACILITY_A);

    expect(nearby.map((item) => item.communityWarning)).toEqual(['CROWDED', 'MAYBE_TAKEN', null, undefined]);
    expect(detail).toMatchObject({ id: FACILITY_A, communityWarning: 'CROWDED' });
    // The screens read it through the typed helper, which takes an unknown value as no warning.
    expect(nearby.map((item) => isCommunityWarning(item.communityWarning))).toEqual([false, true, false, false]);
  });

  it('still rejects an active session whose status it does not know', async () => {
    serve('get', '/parking/sessions/active', { ...session, status: 'PAUSED' });

    await expect(createParkingApi(client()).getActiveParkingSession()).rejects.toBeInstanceOf(
      ContractValidationError,
    );
  });

  describe('ranking evaluation', () => {
    const EVALUATION_ID = '11111111-1111-4111-8111-111111111111';
    const request = { destination: { label: 'Forum Bornova', latitude: 38.45, longitude: 27.2 } };

    it('drops the evaluation id when a candidate was left out, so positions are not misreported', async () => {
      serve(
        'post',
        '/parking/recommendations',
        recommendation({
          evaluationId: EVALUATION_ID,
          candidates: [
            candidate(FACILITY_A, { channel: 'ROADSIDE_SEGMENT' }),
            candidate(FACILITY_B, { baselineOrder: 1 }),
          ],
        }),
      );

      const result = await createParkingApi(client()).recommendParking(request);

      expect(result.candidates.map((c) => c.refId)).toEqual([FACILITY_B]);
      expect(result.evaluationId).toBeNull();
    });

    it('keeps the evaluation id when every candidate is kept', async () => {
      serve(
        'post',
        '/parking/recommendations',
        recommendation({
          evaluationId: EVALUATION_ID,
          rankingVersion: 'DETERMINISTIC_V2',
          candidates: [candidate(FACILITY_A, { reasons: [{ code: 'FULL' }] }), candidate(FACILITY_B)],
        }),
      );

      const result = await createParkingApi(client()).recommendParking(request);

      expect(result.candidates).toHaveLength(2);
      expect(result.evaluationId).toBe(EVALUATION_ID);
    });
  });

  it('reports left-out items and fallbacks by contract name and count only', async () => {
    serve('get', '/places/favourites/parking', {
      items: [
        { id: FACILITY_A, targetKind: 'MUNICIPAL_FACILITY', targetId: FACILITY_A, createdAt: '2026-08-01T10:00:00Z' },
        { id: FACILITY_B, targetKind: 'COMMUNITY_SPOT', targetId: FACILITY_B, createdAt: '2026-08-01T11:00:00Z' },
      ],
    });
    serve('get', '/parking/sessions/active', {
      ...session,
      status: 'ACTIVE',
      endedAt: null,
      completionType: null,
      parkingSource: 'VALET',
    });
    const increment = vi.fn();
    const log = vi.fn();
    const observability: ObservabilityPorts = {
      metrics: { increment, recordDuration: vi.fn() },
      logger: { log },
    };

    await createPlacesApi(client(), observability).listFavouriteParking();
    await createParkingApi(client(), observability).getActiveParkingSession();

    expect(increment.mock.calls.map(([measurement]) => measurement)).toEqual([
      {
        name: 'sdk.contract.unknown_enum.items_dropped',
        value: 1,
        attributes: { contract: 'places.favouriteParkingListResponse' },
      },
      {
        name: 'sdk.contract.unknown_enum.fallbacks_applied',
        value: 1,
        attributes: { contract: 'parking.parkingSessionResponse' },
      },
    ]);
    expect(log).toHaveBeenCalledTimes(2);
    const logged = JSON.stringify(log.mock.calls);
    for (const value of ['COMMUNITY_SPOT', 'VALET', FACILITY_B, session.id]) {
      expect(logged).not.toContain(value);
    }
  });

  it('returns a parsed answer even when the observability ports throw', async () => {
    serve('get', '/places/favourites/parking', {
      items: [
        { id: FACILITY_A, targetKind: 'MUNICIPAL_FACILITY', targetId: FACILITY_A, createdAt: '2026-08-01T10:00:00Z' },
        { id: FACILITY_B, targetKind: 'COMMUNITY_SPOT', targetId: FACILITY_B, createdAt: '2026-08-01T11:00:00Z' },
      ],
    });
    const failing = () => {
      throw new Error('port failed');
    };

    const viaMetrics = await createPlacesApi(client(), {
      metrics: { increment: failing, recordDuration: failing },
    }).listFavouriteParking();
    const viaLogger = await createPlacesApi(client(), { logger: { log: failing } }).listFavouriteParking();

    expect(viaMetrics.map((item) => item.targetId)).toEqual([FACILITY_A]);
    expect(viaLogger.map((item) => item.targetId)).toEqual([FACILITY_A]);
  });

  it('reports nothing for an answer that matches the contract', async () => {
    serve('get', '/parking/sessions/active', { ...session, status: 'ACTIVE', endedAt: null, completionType: null });
    const increment = vi.fn();
    const log = vi.fn();

    await createParkingApi(client(), {
      metrics: { increment, recordDuration: vi.fn() },
      logger: { log },
    }).getActiveParkingSession();

    expect(increment).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});
