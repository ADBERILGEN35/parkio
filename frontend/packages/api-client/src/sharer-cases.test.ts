import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import { createModerationApi } from './moderation';
import { ValidationError } from './sdk-errors';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const SPOT_ID = '00000000-0000-4000-8000-000000000001';
const CASE_ID = '00000000-0000-4000-8000-000000000002';
const ACCOUNT_CASE = { id: '00000000-0000-4000-8000-000000000003', targetType: 'USER', reason: 'SPAM_BEHAVIOR' };

const server = setupServer();
const sent: { to: string; body?: unknown }[] = [];

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  sent.length = 0;
});
afterAll(() => server.close());

const moderationApi = createModerationApi(
  createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }),
);

/** Answers the step from both places with `status`. */
function answerStep(status: 200 | 201) {
  const answer = async ({ request }: { request: Request }) => {
    sent.push({ to: new URL(request.url).pathname, body: await request.json() });
    return HttpResponse.json(ACCOUNT_CASE, { status });
  };
  server.use(
    http.post(`${BASE}/moderation/cases/:caseId/sharer-cases`, answer),
    http.post(`${BASE}/moderation/spot-reviews/:spotId/sharer-cases`, answer),
  );
}

/** From a spot to a case about the person who shared it (PG-18). */
describe('case about the person who shared a spot', () => {
  it('opens one from a case or from the review queue', async () => {
    answerStep(201);

    const fromCase = await moderationApi.openSharerCase({ caseId: CASE_ID }, { reason: 'ABUSE_REPORT' });
    const fromQueue = await moderationApi.openSharerCase({ spotId: SPOT_ID }, { reason: 'SPAM_BEHAVIOR' });

    expect(fromCase).toEqual({ moderationCase: ACCOUNT_CASE, isNew: true });
    expect(fromQueue).toEqual({ moderationCase: ACCOUNT_CASE, isNew: true });
    expect(sent).toEqual([
      { to: `/api/v1/moderation/cases/${CASE_ID}/sharer-cases`, body: { reason: 'ABUSE_REPORT' } },
      { to: `/api/v1/moderation/spot-reviews/${SPOT_ID}/sharer-cases`, body: { reason: 'SPAM_BEHAVIOR' } },
    ]);
  });

  it('tells when the person already had an open case', async () => {
    answerStep(200);

    await expect(
      moderationApi.openSharerCase({ caseId: CASE_ID }, { reason: 'ABUSE_REPORT' }),
    ).resolves.toEqual({ moderationCase: ACCOUNT_CASE, isNew: false });
  });

  it('reads the cases that a spot led to, and stops when the caller aborts', async () => {
    const link = {
      caseId: ACCOUNT_CASE.id,
      originCaseId: CASE_ID,
      parkingSpotId: SPOT_ID,
      reason: 'ABUSE_REPORT',
      openedBy: '00000000-0000-4000-8000-000000000004',
      openedAt: '2026-12-24T10:00:00Z',
    };
    server.use(http.get(`${BASE}/moderation/cases/${CASE_ID}/sharer-cases`, () => HttpResponse.json([link])));

    await expect(moderationApi.getSharerCaseLinks(CASE_ID)).resolves.toEqual([link]);
    const controller = new AbortController();
    controller.abort();
    const { signal } = controller;
    await expect(moderationApi.getSharerCaseLinks(CASE_ID, { signal })).rejects.toBeDefined();
  });

  it('refuses an id that is not a UUID before sending anything', async () => {
    const reason = { reason: 'ABUSE_REPORT' } as const;
    await Promise.all(
      [
        moderationApi.openSharerCase({ caseId: '../reports' }, reason),
        moderationApi.openSharerCase({ spotId: '' }, reason),
        moderationApi.getSharerCaseLinks('..'),
      ].map((refused) => expect(refused).rejects.toBeInstanceOf(ValidationError)),
    );
    expect(sent).toEqual([]);
  });
});
