import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import { createModerationApi } from './moderation';
import { createParkingApi } from './parking';
import { ValidationError } from './sdk-errors';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const SPOT_ID = '00000000-0000-4000-8000-000000000001';
const CASE_ID = '00000000-0000-4000-8000-000000000002';

const server = setupServer();
let requests: string[] = [];

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  requests = [];
});
afterAll(() => server.close());

server.events.on('request:start', ({ request }) => {
  requests.push(`${request.method} ${new URL(request.url).pathname}`);
});

const client = createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() });
const parkingApi = createParkingApi(client);
const moderationApi = createModerationApi(client);

const queueItem = {
  id: SPOT_ID,
  mediaId: '00000000-0000-4000-8000-000000000003',
  latitude: 41.01,
  longitude: 29.02,
  addressText: 'Queue Street 1',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'UNCERTAIN',
  violationReasons: [],
  status: 'PENDING_REVIEW',
  createdAt: '2026-12-03T09:40:00Z',
  publishableUntil: '2026-12-03T10:10:00Z',
  submittedByYou: false,
};

/** The spot review queue (#808): parking-service lists the spots, moderation-service decides one. */
describe('spot review queue API', () => {
  it('reads the queue from parking-service', async () => {
    server.use(http.get(`${BASE}/parking/review-queue`, () => HttpResponse.json([queueItem])));

    const queue = await parkingApi.getSpotReviewQueue();

    expect(queue).toEqual([queueItem]);
    expect(requests).toEqual(['GET /api/v1/parking/review-queue']);
  });

  it('stops reading the queue when the caller aborts', async () => {
    server.use(http.get(`${BASE}/parking/review-queue`, () => HttpResponse.json([queueItem])));
    const controller = new AbortController();
    controller.abort();

    await expect(parkingApi.getSpotReviewQueue({ signal: controller.signal })).rejects.toBeDefined();
  });

  it('posts a decision with its note to moderation-service and returns the case', async () => {
    let body: unknown;
    server.use(
      http.post(`${BASE}/moderation/spot-reviews/:spotId/decision`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ id: CASE_ID, targetId: SPOT_ID, resolutionAction: 'APPROVE' });
      }),
    );

    const decided = await moderationApi.decideSpotReview(SPOT_ID, {
      decision: 'APPROVE',
      note: 'Sign is readable',
    });

    expect(decided).toMatchObject({ id: CASE_ID, resolutionAction: 'APPROVE' });
    expect(body).toEqual({ decision: 'APPROVE', note: 'Sign is readable' });
    expect(requests).toEqual([`POST /api/v1/moderation/spot-reviews/${SPOT_ID}/decision`]);
  });

  it('refuses a spot id that is not a UUID before sending anything', async () => {
    await expect(
      moderationApi.decideSpotReview('../cases', { decision: 'REJECT', note: null }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(requests).toEqual([]);
  });
});

describe('staff report reads', () => {
  it('asks for the reports behind a case with its paging', async () => {
    let query = '';
    server.use(
      http.get(`${BASE}/moderation/cases/:caseId/reports`, ({ request }) => {
        query = new URL(request.url).search;
        return HttpResponse.json([]);
      }),
    );

    await expect(moderationApi.getCaseReports(CASE_ID, { page: 0, size: 50 })).resolves.toEqual([]);
    expect(requests).toEqual([`GET /api/v1/moderation/cases/${CASE_ID}/reports`]);
    expect(query).toBe('?page=0&size=50');
  });

  it('refuses a case id that is not a UUID before sending', async () => {
    await expect(moderationApi.getCaseReports('../appeals')).rejects.toBeInstanceOf(ValidationError);
    expect(requests).toEqual([]);
  });

  it('asks for the reports without a case', async () => {
    let query = '';
    server.use(
      http.get(`${BASE}/moderation/reports`, ({ request }) => {
        query = new URL(request.url).search;
        return HttpResponse.json([]);
      }),
    );

    await expect(moderationApi.getReportsWithoutCase({ size: 20 })).resolves.toEqual([]);
    expect(query).toBe('?withoutCase=true&size=20');
  });
});
