import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import { ValidationError } from './sdk-errors';
import { createParkingApi } from './parking';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const SPOT_ID = '00000000-0000-4000-8000-000000000001';
const SESSION_ID = '00000000-0000-4000-8000-000000000002';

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

function parkingApi() {
  return createParkingApi(
    createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }),
  );
}

/**
 * #683 (MAP-13): ids from routes and deep links reach the path unchecked. A blank id names
 * the collection, `nearby` or `history` names another endpoint, and `..` is resolved away.
 */
describe('parking API path ids', () => {
  it('sends a spot id that is a UUID, percent-encoded', async () => {
    server.use(
      http.get(`${BASE}/parking/spots/:id`, () => HttpResponse.json({ id: SPOT_ID })),
    );
    await parkingApi().getSpot(SPOT_ID.toUpperCase());
    expect(requests).toEqual([`GET /api/v1/parking/spots/${SPOT_ID.toUpperCase()}`]);
  });

  const notIds = ['', '   ', '.', '..', 'nearby', 'history', '../users/me', 'spot 1'];

  it.each(notIds)('refuses spot id %j before any request', async (id) => {
    const api = parkingApi();
    await expect(api.getSpot(id)).rejects.toBeInstanceOf(ValidationError);
    await expect(api.getSpotMediaAccessUrl(id)).rejects.toBeInstanceOf(ValidationError);
    await expect(api.verifySpot(id, { result: 'AVAILABLE' }, 'verify-key')).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(api.claimSpot(id, 'claim-key')).rejects.toBeInstanceOf(ValidationError);
    await expect(api.getMySpot(id)).rejects.toBeInstanceOf(ValidationError);
    await expect(api.withdrawSpot(id)).rejects.toBeInstanceOf(ValidationError);
    expect(requests).toEqual([]);
  });

  it.each(notIds)('refuses facility id %j before any request', async (id) => {
    await expect(parkingApi().getMunicipalFacility(id)).rejects.toBeInstanceOf(ValidationError);
    expect(requests).toEqual([]);
  });

  it.each(notIds)('refuses session id %j before any request', async (id) => {
    const api = parkingApi();
    await expect(api.completeParkingSession(id, 'complete-key')).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(api.confirmActiveParkingSession(id)).rejects.toBeInstanceOf(ValidationError);
    await expect(api.cancelParkingSession(id, 'cancel-key')).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(api.deleteParkingSession(id)).rejects.toBeInstanceOf(ValidationError);
    expect(requests).toEqual([]);
  });

  it('names the refused parameter in the error', async () => {
    const error = await parkingApi()
      .getSpot('nearby')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).code).toBe('INVALID_PATH_ID');
    expect((error as ValidationError).fieldErrors).toEqual([
      { field: 'spotId', message: 'must be a UUID' },
    ]);
  });

  it('withdraws a spot without a body, and answers the owner’s view of it', async () => {
    const withdrawn = { id: SPOT_ID, status: 'EXPIRED', endReason: 'WITHDRAWN_BY_OWNER' };
    let sent = '';
    server.use(
      http.post(`${BASE}/parking/spots/:id/withdraw`, async ({ request }) => {
        sent = await request.text();
        return HttpResponse.json(withdrawn);
      }),
    );
    await expect(parkingApi().withdrawSpot(SPOT_ID)).resolves.toEqual(withdrawn);
    expect(requests).toEqual([`POST /api/v1/parking/spots/${SPOT_ID}/withdraw`]);
    expect(sent).toBe('');
  });

  it('still sends valid session ids', async () => {
    server.use(http.delete(`${BASE}/parking/sessions/:id`, () => new HttpResponse(null, { status: 204 })));
    await parkingApi().deleteParkingSession(SESSION_ID);
    expect(requests).toEqual([`DELETE /api/v1/parking/sessions/${SESSION_ID}`]);
  });
});
