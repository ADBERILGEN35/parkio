import type { ParkingSessionResponse } from '@parkio/types';
import { describe, expect, it, vi } from 'vitest';
import type { ParkioSdk } from '@/app/sdk';
import { parkingKeys } from '@/data/keys';
import { createTestQueryClient } from '@/test/utils';
import {
  createCancelParkingSessionMutationOptions,
  createCompleteParkingSessionMutationOptions,
  createConfirmActiveParkingSessionMutationOptions,
  createDeleteParkingSessionHistoryMutationOptions,
  createDeleteParkingSessionMutationOptions,
} from './parkingSession';
import { createStartParkingSessionMutationOptions } from './startParkingSession';

const sessionId = '11111111-1111-4111-8111-111111111111';

const activeSession: ParkingSessionResponse = {
  id: sessionId,
  status: 'ACTIVE',
  parkingSource: 'MANUAL',
  startedAt: '2026-07-25T10:00:00.000Z',
  endedAt: null,
  latitude: 41,
  longitude: 29,
  estimatedFee: null,
  lastConfirmedAt: '2026-07-25T10:00:00.000Z',
  completionType: null,
};

const completedSession: ParkingSessionResponse = {
  ...activeSession,
  status: 'COMPLETED',
  endedAt: '2026-07-25T11:00:00.000Z',
  completionType: 'MANUAL',
};

function createSdk(): ParkioSdk {
  return {
    parkingApi: {
      startParkingSession: vi.fn(async () => activeSession),
      completeParkingSession: vi.fn(async () => completedSession),
      confirmActiveParkingSession: vi.fn(async () => ({ ...activeSession, lastConfirmedAt: '2026-07-26T10:00:00.000Z' })),
      cancelParkingSession: vi.fn(async () => ({ ...completedSession, status: 'CANCELLED' })),
      deleteParkingSession: vi.fn(async () => undefined),
      deleteParkingSessionHistory: vi.fn(async () => undefined),
    },
  } as unknown as ParkioSdk;
}

describe('ParkingSession mutation options', () => {
  it('start writes the returned session into the active-session cache', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    const options = createStartParkingSessionMutationOptions(sdk, client);

    const started = await options.mutationFn({ latitude: 41, longitude: 29 });
    options.onSuccess(started);

    expect(sdk.parkingApi.startParkingSession).toHaveBeenCalledOnce();
    expect(client.getQueryData(parkingKeys.activeSession())).toEqual(activeSession);
  });

  it('complete clears the active-session cache and refreshes history', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    client.setQueryData(parkingKeys.activeSession(), activeSession);
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const options = createCompleteParkingSessionMutationOptions(sdk, client);

    const result = await options.mutationFn(sessionId);
    await options.onSuccess(result);

    expect(sdk.parkingApi.completeParkingSession).toHaveBeenCalledOnce();
    expect(client.getQueryData(parkingKeys.activeSession())).toBeNull();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.sessionHistoryRoot() });
  });

  it('cancel clears the active-session cache and refreshes history', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    client.setQueryData(parkingKeys.activeSession(), activeSession);
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const options = createCancelParkingSessionMutationOptions(sdk, client);

    const result = await options.mutationFn(sessionId);
    await options.onSuccess(result);

    expect(sdk.parkingApi.cancelParkingSession).toHaveBeenCalledOnce();
    expect(client.getQueryData(parkingKeys.activeSession())).toBeNull();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.sessionHistoryRoot() });
  });

  it.each([
    ['the end of a record', activeSession, createCompleteParkingSessionMutationOptions, completedSession, null],
    ['a cancel', activeSession, createCancelParkingSessionMutationOptions, { ...completedSession, status: 'CANCELLED' }, null],
    ['a new record', null, createStartParkingSessionMutationOptions, activeSession, activeSession],
  ] as const)('keeps %s when a read that left before it is answered after it', async (_what, before, options, answer, after) => {
    const client = createTestQueryClient();
    const queryKey = parkingKeys.activeSession();
    client.setQueryData(queryKey, before);
    let answerOldRead!: () => void;
    const answered = new Promise<void>((resolve) => (answerOldRead = resolve));
    client.fetchQuery({ queryKey, queryFn: () => answered.then(() => before) }).catch(() => undefined);

    await options(createSdk(), client).onSuccess(answer as ParkingSessionResponse);
    answerOldRead();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(client.getQueryData(queryKey)).toEqual(after);
  });

  it('does not clear active-session when a terminal call unexpectedly returns ACTIVE', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    client.setQueryData(parkingKeys.activeSession(), activeSession);
    const options = createCompleteParkingSessionMutationOptions(sdk, client);

    await options.onSuccess(activeSession);

    expect(client.getQueryData(parkingKeys.activeSession())).toEqual(activeSession);
  });

  it('refreshes the claimed spot and the map lists after a record of a claim ends', async () => {
    const client = createTestQueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const options = createCancelParkingSessionMutationOptions(createSdk(), client);
    const ended = { ...completedSession, status: 'CANCELLED', spotId: 'spot-1' } as ParkingSessionResponse;

    await options.onSuccess(ended);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.spot('spot-1') });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.nearbyRoot() });

    invalidate.mockClear();
    await options.onSuccess({ ...ended, spotId: null });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: parkingKeys.nearbyRoot() });
  });

  it('delete takes the record out of every loaded page at once', async () => {
    const client = createTestQueryClient();
    const key = [...parkingKeys.sessionHistoryRoot(), 20];
    const other = { ...completedSession, id: '22222222-2222-4222-8222-222222222222' };
    client.setQueryData(key, {
      pages: [{ items: [other], nextCursor: 'next' }, { items: [completedSession], nextCursor: null }],
      pageParams: [undefined, 'next'],
    });
    const options = createDeleteParkingSessionMutationOptions(createSdk(), client);

    options.onSuccess(undefined, sessionId);

    expect(client.getQueryData(key)).toEqual({
      pages: [{ items: [other], nextCursor: 'next' }, { items: [], nextCursor: null }],
      pageParams: [undefined, 'next'],
    });
  });

  it('delete session invalidates history and preserves the active entry', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    client.setQueryData(parkingKeys.activeSession(), activeSession);
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const options = createDeleteParkingSessionMutationOptions(sdk, client);

    await options.mutationFn(sessionId);
    options.onSuccess(undefined, sessionId);

    expect(sdk.parkingApi.deleteParkingSession).toHaveBeenCalledWith(sessionId);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.sessionHistoryRoot() });
    expect(client.getQueryData(parkingKeys.activeSession())).toEqual(activeSession);
  });

  it('delete history invalidates the history root only', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const options = createDeleteParkingSessionHistoryMutationOptions(sdk, client);

    await options.mutationFn();
    await options.onSuccess();

    expect(sdk.parkingApi.deleteParkingSessionHistory).toHaveBeenCalledOnce();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.sessionHistoryRoot() });
  });

  it('confirm-active writes the refreshed ACTIVE session into cache', async () => {
    const sdk = createSdk();
    const client = createTestQueryClient();
    client.setQueryData(parkingKeys.activeSession(), activeSession);
    const options = createConfirmActiveParkingSessionMutationOptions(sdk, client);

    const confirmed = await options.mutationFn(sessionId);
    options.onSuccess(confirmed);

    expect(sdk.parkingApi.confirmActiveParkingSession).toHaveBeenCalledWith(sessionId);
    expect(client.getQueryData(parkingKeys.activeSession())).toEqual(confirmed);
    expect(confirmed.status).toBe('ACTIVE');
  });
});
