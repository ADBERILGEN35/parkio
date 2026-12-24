import type { ParkingSessionResponse } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { API_BASE, server } from './server';

export const RUNNING_RECORD: ParkingSessionResponse = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  status: 'ACTIVE',
  parkingSource: 'MANUAL',
  startedAt: '2026-07-25T20:00:00.000Z',
  endedAt: null,
  latitude: 38.4237001,
  longitude: 27.1428004,
  estimatedFee: null,
  lastConfirmedAt: '2026-07-25T20:00:00.000Z',
  completionType: null,
};

/** Two hours after {@link RUNNING_RECORD} started. */
export const RECORD_NOW = new Date('2026-07-25T22:00:00.000Z');

/** Parked for so long that the app asks whether the car is still there. */
export const YESTERDAYS_RECORD: ParkingSessionResponse = {
  ...RUNNING_RECORD,
  startedAt: '2026-07-24T12:00:00.000Z',
  lastConfirmedAt: '2026-07-24T12:00:00.000Z',
};

/** Of a spot that the driver has just claimed: leaving now gives the spot back. */
export const CLAIMED_RECORD: ParkingSessionResponse = {
  ...RUNNING_RECORD,
  parkingSource: 'COMMUNITY',
  startedAt: '2026-07-25T21:58:00.000Z',
  lastConfirmedAt: '2026-07-25T21:58:00.000Z',
  spotId: '0b8f6c3a-0000-4000-8000-000000000001',
  claimUndoableUntil: '2026-07-25T22:01:00.000Z',
};

/** The server of a driver whose record runs until a request of the page ends it. */
export function serveRecord(record: ParkingSessionResponse | null = RUNNING_RECORD) {
  const parking = { running: record };
  server.use(
    http.get(`${API_BASE}/parking/sessions/active`, () =>
      parking.running ? HttpResponse.json(parking.running) : new HttpResponse(null, { status: 204 }),
    ),
    http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
      HttpResponse.json({
        confirmAfterMs: 86_400_000,
        reminder2AfterMs: 172_800_000,
        autoCompleteAfterMs: 259_200_000,
        confirmAfter: 'PT24H',
        reminder2After: 'PT48H',
        autoCompleteAfter: 'PT72H',
        remindersEnabled: true,
        autoCompleteEnabled: true,
      }),
    ),
  );
  return {
    /** Ends the record at the request, and gives `answer` for it: the ended record, or a failure. */
    endsAt(
      request: 'complete' | 'cancel' | 'confirm-active',
      answer: Partial<ParkingSessionResponse> | (() => Response | Promise<Response>),
    ) {
      server.use(
        http.post(`${API_BASE}/parking/sessions/:id/${request}`, async () => {
          const ended = { ...parking.running, endedAt: new Date().toISOString(), completionType: 'MANUAL' };
          parking.running = null;
          return typeof answer === 'function' ? answer() : HttpResponse.json({ ...ended, ...answer });
        }),
      );
    },
  };
}
