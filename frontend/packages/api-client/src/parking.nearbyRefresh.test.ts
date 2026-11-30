import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import { createParkingApi } from './parking';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const server = setupServer();
let urls: URL[] = [];

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  urls = [];
});
afterAll(() => server.close());

function parkingApi() {
  server.use(
    http.get(`${BASE}/parking/spots/nearby`, ({ request }) => {
      urls.push(new URL(request.url));
      return HttpResponse.json([]);
    }),
  );
  return createParkingApi(
    createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }),
  );
}

/** #669: polling must not write a search-log row (location) on every refetch. */
describe('getNearbySpots refresh marker', () => {
  it('sends a search the user made without the refresh marker', async () => {
    await parkingApi().getNearbySpots({ lat: 41, lng: 29, radius: 800 });
    expect(urls[0]?.searchParams.get('refresh')).toBeNull();
    expect(urls[0]?.searchParams.get('lat')).toBe('41');
  });

  it('marks an automatic refetch so the server does not log it as a search', async () => {
    await parkingApi().getNearbySpots({ lat: 41, lng: 29 }, undefined, { refresh: true });
    expect(urls[0]?.searchParams.get('refresh')).toBe('true');
    expect(urls[0]?.searchParams.get('lng')).toBe('29');
  });
});
