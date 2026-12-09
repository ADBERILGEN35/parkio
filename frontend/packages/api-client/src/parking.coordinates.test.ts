import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import { createParkingApi } from './parking';
import { createPublicExploreApi } from './public-explore';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';

const server = setupServer();
let queries: URLSearchParams[] = [];

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  queries = [];
});
afterAll(() => server.close());

server.events.on('request:start', ({ request }) => {
  queries.push(new URL(request.url).searchParams);
});

function client() {
  return createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() });
}

function sentLng(): number {
  expect(queries).toHaveLength(1);
  return Number(queries[0]?.get('lng'));
}

/**
 * A map panned across a world copy reports its centre outside ±180 degrees; the server refuses
 * such a nearby query, so the client sends the same meridian within range.
 */
describe('nearby queries from a map panned across a world copy', () => {
  it.each([
    ['spots', '/parking/spots/nearby', (lng: number) => createParkingApi(client()).getNearbySpots({ lat: 38.4, lng })],
    [
      'facilities',
      '/parking/facilities/nearby',
      (lng: number) => createParkingApi(client()).getNearbyMunicipalFacilities({ lat: 38.4, lng }),
    ],
    [
      'roadside segments',
      '/parking/roadside/nearby',
      (lng: number) => createParkingApi(client()).getNearbyRoadsideSegments({ lat: 38.4, lng }),
    ],
    [
      'public explore',
      '/public/explore/facilities',
      (lng: number) => createPublicExploreApi(client()).list({ lat: 38.4, lng }),
    ],
  ])('wraps the longitude of %s', async (_name, path, call) => {
    server.use(
      http.get(`${BASE}${path}`, () =>
        HttpResponse.json(path.startsWith('/public') ? { facilities: [] } : []),
      ),
    );

    await call(387.1);
    expect(sentLng()).toBeCloseTo(27.1, 9);
    queries = [];

    await call(-332.9);
    expect(sentLng()).toBeCloseTo(27.1, 9);
    queries = [];

    await call(27.1);
    expect(sentLng()).toBe(27.1);
    expect(Number(queries[0]?.get('lat'))).toBe(38.4);
  });
});
