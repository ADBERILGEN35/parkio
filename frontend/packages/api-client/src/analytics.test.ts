import type { AnalyticsDateRange } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAnalyticsApi } from './analytics';
import { createApiClient } from './client';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function analyticsApi() {
  return createAnalyticsApi(createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }));
}

/** Answers `path` with `rows` and records the query string of every request. */
function serve(path: string, rows: unknown[]) {
  const queries: string[] = [];
  server.use(
    http.get(`${BASE}${path}`, ({ request }) => {
      queries.push(new URL(request.url).search);
      return HttpResponse.json(rows);
    }),
  );
  return queries;
}

const day = { date: '2026-12-01', metricType: 'PARKING_CREATED', eventCount: 3, sumValue: 3 };
const refunds = {
  date: '2026-12-01',
  penaltyRefunds: 2,
  penaltyRefundPoints: 20,
  rewardReversals: 1,
  rewardReversalPoints: 5,
};

describe('daily analytics over a range of UTC days', () => {
  it.each([
    ['/analytics/daily', day, (range?: AnalyticsDateRange) => analyticsApi().getDailyAnalytics(range)],
    ['/analytics/points-refunds', refunds, (range?: AnalyticsDateRange) => analyticsApi().getDailyPointsRefunds(range)],
  ] as const)('%s sends from and to, each only when set', async (path, row, read) => {
    const queries = serve(path, [row]);

    await expect(read({ from: '2026-12-01', to: '2026-12-07' })).resolves.toEqual([row]);
    await read({ to: '2026-12-07' });
    await read({ from: '2026-12-01' });
    await read({ from: '', to: undefined });
    await read();

    expect(queries).toEqual(['?from=2026-12-01&to=2026-12-07', '?to=2026-12-07', '?from=2026-12-01', '', '']);
  });

  it('can still be handed to a query as it is: the context a query passes is not a range', async () => {
    const queries = serve('/analytics/daily', [day]);
    const context = { queryKey: ['analytics', 'daily'] as const, signal: new AbortController().signal, meta: undefined };
    // The analytics page passes the reader itself as its query function.
    const queryFn: (queryContext: typeof context) => Promise<unknown> = analyticsApi().getDailyAnalytics;

    await expect(queryFn(context)).resolves.toEqual([day]);
    expect(queries).toEqual(['']);
  });
});
