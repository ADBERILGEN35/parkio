import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import { createPlacesApi } from './places';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const PLACE_ID = '11111111-1111-4111-8111-111111111111';
const FACILITY_A = '22222222-2222-4222-8222-222222222222';
const FACILITY_B = '33333333-3333-4333-8333-333333333333';

const requests: { method: string; path: string; search: string }[] = [];
const server = setupServer(
  http.all(`${BASE}/places/*`, ({ request }) => {
    const url = new URL(request.url);
    requests.push({ method: request.method, path: url.pathname.replace('/api/v1', ''), search: url.search });
    if (url.pathname.endsWith('/favourites/parking/status')) {
      return HttpResponse.json({ favouritedTargetIds: [FACILITY_A] });
    }
    return new HttpResponse(null, { status: 204 });
  }),
);

function placesApi() {
  return createPlacesApi(createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }));
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  requests.length = 0;
});
afterAll(() => server.close());

/** #684: the management actions use the endpoints user-service already has. */
describe('places management', () => {
  it('removes a saved place (home, work or custom) by id', async () => {
    await placesApi().deleteSavedPlace(PLACE_ID);
    expect(requests).toEqual([{ method: 'DELETE', path: `/places/saved/${PLACE_ID}`, search: '' }]);
  });

  it('removes a favourite parking facility by its target id', async () => {
    await placesApi().removeFavouriteParking(FACILITY_A);
    expect(requests).toEqual([
      { method: 'DELETE', path: `/places/favourites/parking/${FACILITY_A}`, search: '' },
    ]);
  });

  it('removes a favourite destination by id', async () => {
    await placesApi().deleteFavouriteDestination(PLACE_ID);
    expect(requests).toEqual([
      { method: 'DELETE', path: `/places/favourites/destinations/${PLACE_ID}`, search: '' },
    ]);
  });

  it('clears recent destinations and recent parking', async () => {
    await placesApi().clearRecentDestinations();
    await placesApi().clearRecentParking();
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'DELETE /places/recents/destinations',
      'DELETE /places/recents/parking',
    ]);
  });
});

/** #684, CON-05: Spring binds `@RequestParam List<UUID> targetIds` from repeated `targetIds=`. */
describe('favouriteParkingStatus', () => {
  it('repeats targetIds without brackets', async () => {
    const status = await placesApi().favouriteParkingStatus([FACILITY_A, FACILITY_B]);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.search).toBe(`?targetIds=${FACILITY_A}&targetIds=${FACILITY_B}`);
    expect(status.favouritedTargetIds).toEqual([FACILITY_A]);
  });
});
