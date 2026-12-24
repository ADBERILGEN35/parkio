import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConflictError, NetworkError, ServerError } from '@parkio/api-client';
import type { CreateSpotRequest, Spot } from '@parkio/types';
import { useShareDraftStore } from '@/features/share/state/shareDraftStore';
import { useCreateSpot } from '@/features/share/useCreateSpot';
import * as api from '@/services/api';

jest.mock('@/services/api', () => ({
  parkingApi: { createParkingSpot: jest.fn() },
}));

const createParkingSpot = api.parkingApi.createParkingSpot as jest.Mock;

const apiError = (code: string) => ({
  code,
  message: code,
  traceId: 't',
  timestamp: '2026-11-30T09:00:00Z',
});

function spotFor(id: string, request: CreateSpotRequest): Spot {
  return {
    id,
    mediaId: request.mediaId,
    latitude: request.latitude,
    longitude: request.longitude,
    addressText: request.addressText ?? null,
    description: request.description ?? null,
    manualLocationEdited: request.manualLocationEdited ?? false,
    suitableVehicleTypes: request.suitableVehicleTypes,
    parkingContext: request.parkingContext,
    legalStatus: request.legalStatus,
    violationReasons: request.violationReasons ?? [],
    status: 'PENDING_VALIDATION',
    expiresAt: null,
    createdAt: '2026-11-30T09:00:00Z',
    updatedAt: '2026-11-30T09:00:00Z',
    ownerUserId: '00000000-0000-4000-8000-0000000007b1',
    confidenceScore: 0,
    verificationCount: 0,
    filledReportCount: 0,
  };
}

/**
 * A create endpoint that keeps Idempotency-Keys like parking-service: a committed key replays its
 * spot for the same body, and any other body under that key is refused with 409
 * IDEMPOTENCY_KEY_CONFLICT. The first create commits, but its response is lost. `failsBeforeCommit`
 * picks bodies that fail without committing.
 */
function parkingService(failsBeforeCommit: (request: CreateSpotRequest) => boolean = () => false) {
  const committed = new Map<string, { body: string; spot: Spot }>();
  const keys: string[] = [];
  createParkingSpot.mockImplementation(async (request: CreateSpotRequest, key: string) => {
    keys.push(key);
    const body = JSON.stringify(request);
    const earlier = committed.get(key);
    if (earlier) {
      if (earlier.body !== body) {
        throw new ConflictError(apiError('IDEMPOTENCY_KEY_CONFLICT'));
      }
      return earlier.spot;
    }
    if (failsBeforeCommit(request)) {
      throw new ServerError(503, apiError('SERVICE_UNAVAILABLE'));
    }
    const spot = spotFor(`spot-${committed.size + 1}`, request);
    committed.set(key, { body, spot });
    if (keys.length === 1) {
      throw new NetworkError();
    }
    return spot;
  });
  return { keys, spots: () => [...committed.values()].map((entry) => entry.spot) };
}

function startDraft() {
  const draft = useShareDraftStore.getState();
  draft.reset();
  draft.setMediaId('00000000-0000-4000-8000-0000000007a1');
  draft.setLocation({ latitude: 38.4237, longitude: 27.1428 });
  draft.setLegalStatus('LEGAL');
}

function renderCreateSpot() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useCreateSpot(), { wrapper });
}

async function publish(hook: ReturnType<typeof renderCreateSpot>): Promise<{ spot?: Spot; error?: unknown }> {
  const outcome: { spot?: Spot; error?: unknown } = {};
  await act(async () => {
    try {
      outcome.spot = (await hook.result.current.publish()) ?? undefined;
    } catch (error) {
      outcome.error = error;
    }
  });
  return outcome;
}

function describeAs(description: string) {
  act(() => {
    useShareDraftStore.getState().setDescription(description);
  });
}

describe('useCreateSpot: one idempotency key per request body (#719)', () => {
  beforeEach(() => {
    createParkingSpot.mockReset();
    startDraft();
  });

  it('an edited publish after a lost response gets its own key, so it is created and not refused', async () => {
    const server = parkingService();
    const hook = renderCreateSpot();

    expect((await publish(hook)).error).toBeInstanceOf(NetworkError);
    describeAs('Near the gate');
    const edited = await publish(hook);

    expect(edited.error).toBeUndefined();
    expect(edited.spot?.description).toBe('Near the gate');
    expect(server.keys).toHaveLength(2);
    expect(server.keys[1]).not.toBe(server.keys[0]);
    // One spot per body: the lost first one, and the edited one.
    expect(server.spots().map((spot) => spot.description)).toEqual([null, 'Near the gate']);
  });

  it('a retry after a lost response reuses the key, so the server replays the spot', async () => {
    const server = parkingService();
    const hook = renderCreateSpot();

    await publish(hook);
    const retried = await publish(hook);

    expect(retried.spot?.id).toBe('spot-1');
    expect(server.keys).toEqual([server.keys[0], server.keys[0]]);
    expect(server.spots()).toHaveLength(1);
  });

  it('going back to the first body after a failed edit reuses its key, so its spot is not created twice', async () => {
    const server = parkingService((request) => request.description === 'Near the gate');
    const hook = renderCreateSpot();

    await publish(hook);
    describeAs('Near the gate');
    expect((await publish(hook)).error).toBeInstanceOf(ServerError);
    describeAs('');
    const reverted = await publish(hook);

    expect(reverted.spot?.id).toBe('spot-1');
    expect(server.keys).toHaveLength(3);
    expect(server.keys[1]).not.toBe(server.keys[0]);
    expect(server.keys[2]).toBe(server.keys[0]);
    expect(server.spots()).toHaveLength(1);
  });

  it('a success clears the keys, so the next draft gets a new key even for the same body', async () => {
    const keys: string[] = [];
    createParkingSpot.mockImplementation(async (request: CreateSpotRequest, key: string) => {
      keys.push(key);
      return spotFor(`spot-${keys.length}`, request);
    });
    const hook = renderCreateSpot();

    expect((await publish(hook)).spot?.id).toBe('spot-1');
    startDraft();
    expect((await publish(hook)).spot?.id).toBe('spot-2');

    expect(createParkingSpot.mock.calls[1][0]).toEqual(createParkingSpot.mock.calls[0][0]);
    expect(keys[1]).not.toBe(keys[0]);
  });
});

/** MM-1: an answer that arrives after its draft was given up belongs to no draft on the phone. */
describe('useCreateSpot when the draft changes while the request runs', () => {
  it('leaves the draft that was started meanwhile alone', async () => {
    startDraft();
    let answer: (spot: Spot) => void = () => undefined;
    let sent: CreateSpotRequest | undefined;
    createParkingSpot.mockReset();
    createParkingSpot.mockImplementation((request: CreateSpotRequest) => {
      sent = request;
      return new Promise<Spot>((resolve) => (answer = resolve));
    });
    const hook = renderCreateSpot();
    let running: Promise<Spot | null> = Promise.resolve(null);
    act(() => {
      running = hook.result.current.publish();
    });

    await act(async () => {
      await useShareDraftStore.getState().cancelAndClear();
    });
    act(() => useShareDraftStore.getState().setPhoto({ uri: 'file://second.jpg', width: 1, height: 1 }));
    await act(async () => {
      answer(spotFor('spot-1', sent!));
      expect(await running).toBeNull();
    });

    expect(useShareDraftStore.getState().photo?.uri).toBe('file://second.jpg');
  });

  it('has no failure to tell about a draft that was given up', async () => {
    startDraft();
    let fail: (error: Error) => void = () => undefined;
    createParkingSpot.mockReset();
    createParkingSpot.mockReturnValue(new Promise<Spot>((_answer, reject) => (fail = reject)));
    const hook = renderCreateSpot();
    let running: Promise<Spot | null> = Promise.resolve(null);
    act(() => {
      running = hook.result.current.publish();
    });

    // By the person, or by their sign-out.
    await act(async () => {
      await useShareDraftStore.getState().cancelAndClear();
    });
    await act(async () => {
      fail(new NetworkError());
      expect(await running).toBeNull();
    });
  });
});
