import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import { createParkingApi } from './parking';
import { ValidationError } from './sdk-errors';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';

const server = setupServer();
let queries: string[] = [];

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  queries = [];
});
afterAll(() => server.close());

const api = createParkingApi(
  createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }),
);

function answerMySpots() {
  server.use(
    http.get(`${BASE}/parking/my-spots`, ({ request }) => {
      queries.push(new URL(request.url).search);
      return HttpResponse.json([]);
    }),
  );
}

describe('parkingApi.getMySpots limit', () => {
  it('asks for all spots without a limit, as before', async () => {
    answerMySpots();
    await expect(api.getMySpots()).resolves.toEqual([]);
    expect(queries).toEqual(['']);
  });

  it('sends a limit from 1 to 200', async () => {
    answerMySpots();
    await api.getMySpots({ limit: 1 });
    await api.getMySpots({ limit: 200 });
    expect(queries).toEqual(['?limit=1', '?limit=200']);
  });

  it.each([0, 201, -5, 2.5, Number.NaN])('refuses limit %s before sending', async (limit) => {
    answerMySpots();
    const refusal = api.getMySpots({ limit });
    await expect(refusal).rejects.toBeInstanceOf(ValidationError);
    // A catalogue code, so the apps show its text instead of the fallback.
    await expect(refusal).rejects.toMatchObject({ code: 'INVALID_REQUEST', status: 400 });
    expect(queries).toEqual([]);
  });
});
