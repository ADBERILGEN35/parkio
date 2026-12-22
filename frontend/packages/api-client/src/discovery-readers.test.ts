import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import { ContractValidationError, ParkioSdkError } from './errors';
import { ROADSIDE_PUBLISHED_HEADER, createParkingApi } from './parking';
import { createPublicExploreApi } from './public-explore';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function parkingApi() {
  return createParkingApi(createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }));
}

function exploreApi() {
  return createPublicExploreApi(createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }));
}

const near = { lat: 38.45, lng: 27.2 };
const item = { id: '00000000-0000-4000-8000-0000000000e1', latitude: 38.45, longitude: 27.2, viewerOwnsSpot: false };
const other = { ...item, id: '00000000-0000-4000-8000-0000000000e2' };

/** 200 answers a captive portal, a misrouted proxy or a broken cache can give instead of a list. */
const malformedLists: ReadonlyArray<[string, () => Response]> = [
  ['an HTML page', () => HttpResponse.text('<html><body>Sign in to the Wi-Fi</body></html>', { headers: { 'Content-Type': 'text/html' } })],
  ['an object', () => HttpResponse.json({ unexpected: true })],
  ['null', () => HttpResponse.json(null)],
  ['a list of non-objects', () => HttpResponse.json([item, 1, 'two', null])],
  ['an item without an id', () => HttpResponse.json([item, { unexpected: true }])],
  ['an item without a text id', () => HttpResponse.json([{ ...item, id: 7 }])],
];

const readers = [
  ['nearby spots', '/parking/spots/nearby', () => parkingApi().getNearbySpots(near)],
  ['nearby car parks', '/parking/facilities/nearby', () => parkingApi().getNearbyMunicipalFacilities(near)],
  [
    'nearby car parks with the roadside flag',
    '/parking/facilities/nearby',
    () => parkingApi().getNearbyMunicipalFacilitiesWithRoadsideFlag(near),
  ],
  ['nearby roadside segments', '/parking/roadside/nearby', () => parkingApi().getNearbyRoadsideSegments(near)],
] as const;

describe('discovery readers and an answer that does not come (E2E-WB-38)', () => {
  /** The timeout each reader sends its request with. */
  async function timeoutOf(read: (client: ReturnType<typeof createApiClient>) => Promise<unknown>) {
    const client = createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() });
    let timeout: number | undefined;
    client.defaults.adapter = (config) => {
      timeout = config.timeout;
      return Promise.reject(new Error('not sent'));
    };
    await read(client).catch(() => undefined);
    return timeout;
  }

  it.each([
    ['nearby spots', (client) => createParkingApi(client).getNearbySpots(near)],
    ['nearby car parks', (client) => createParkingApi(client).getNearbyMunicipalFacilities(near)],
    ['the map car parks', (client) => createParkingApi(client).getNearbyMunicipalFacilitiesWithRoadsideFlag(near)],
    ['nearby roadside segments', (client) => createParkingApi(client).getNearbyRoadsideSegments(near)],
    ['public Explore', (client) => createPublicExploreApi(client).list(near)],
  ] as Array<[string, (client: ReturnType<typeof createApiClient>) => Promise<unknown>]>)(
    '%s: gives a list search up after 10 s, not after the 30 s of other requests',
    async (_, read) => {
      expect(await timeoutOf(read)).toBe(10_000);
      expect(await timeoutOf((client) => createParkingApi(client).getSpot(item.id))).toBe(30_000);
    },
  );
});

describe('discovery readers and a malformed 200 answer', () => {
  for (const [reader, path, read] of readers) {
    it.each(malformedLists)(`${reader}: %s fails like a failed request`, async (_, answer) => {
      server.use(http.get(`${BASE}${path}`, answer));

      const failure = await read().then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(ContractValidationError);
      expect(failure).toBeInstanceOf(ParkioSdkError);
      expect(failure).toMatchObject({ kind: 'contract', code: 'CONTRACT_VALIDATION_FAILED', retryable: false });
    });

    it(`${reader}: a well-formed list, empty or not, is read as it is`, async () => {
      server.use(http.get(`${BASE}${path}`, () => HttpResponse.json([item, other])));
      await expect(read()).resolves.toEqual(
        reader.endsWith('flag') ? { facilities: [item, other], roadsidePublished: null } : [item, other],
      );

      // An item the screens cannot place stays in the list: they leave it out, as before.
      const unplaced = { ...other, latitude: null };
      server.use(http.get(`${BASE}${path}`, () => HttpResponse.json([item, unplaced])));
      await expect(read()).resolves.toEqual(
        reader.endsWith('flag') ? { facilities: [item, unplaced], roadsidePublished: null } : [item, unplaced],
      );

      server.use(http.get(`${BASE}${path}`, () => HttpResponse.json([])));
      await expect(read()).resolves.toEqual(reader.endsWith('flag') ? { facilities: [], roadsidePublished: null } : []);
    });
  }

  const malformedEnvelopes: ReadonlyArray<[string, () => Response]> = [
    ['an HTML page', () => HttpResponse.text('<html></html>', { headers: { 'Content-Type': 'text/html' } })],
    ['a list', () => HttpResponse.json([item])],
    ['an object without facilities', () => HttpResponse.json({ unexpected: true })],
    ['facilities that are not a list', () => HttpResponse.json({ facilities: { 0: item } })],
    ['a facility that is not an object', () => HttpResponse.json({ facilities: [item, null] })],
  ];

  it.each(malformedEnvelopes)('Explore: %s fails like a failed request', async (_, answer) => {
    server.use(http.get(`${BASE}/public/explore/facilities`, answer));

    await expect(exploreApi().list(near)).rejects.toBeInstanceOf(ContractValidationError);
  });

  it('Explore: reads a discovery with the time it was built, and one from an older server without it', async () => {
    const discovery = {
      facilities: [item],
      municipalTotalInScope: 1,
      municipalHiddenCount: 0,
      communitySpotCountInScope: null,
    };
    server.use(
      http.get(`${BASE}/public/explore/facilities`, () =>
        HttpResponse.json({ ...discovery, generatedAt: '2026-08-06T12:00:00Z' }),
      ),
    );
    const withTime = await exploreApi().list(near);
    expect(withTime).toEqual({ ...discovery, generatedAt: '2026-08-06T12:00:00Z' });
    expect(withTime.generatedAt).toBe('2026-08-06T12:00:00Z');

    server.use(http.get(`${BASE}/public/explore/facilities`, () => HttpResponse.json(discovery)));
    await expect(exploreApi().list(near)).resolves.toEqual(discovery);
  });
});

describe('nearby car parks with the roadside flag', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['TRUE', true],
    ['yes', null],
    ['', null],
  ] as const)('reads the header value %j as %j', async (value, expected) => {
    server.use(
      http.get(`${BASE}/parking/facilities/nearby`, () =>
        HttpResponse.json([item], { headers: { [ROADSIDE_PUBLISHED_HEADER]: value } }),
      ),
    );

    await expect(parkingApi().getNearbyMunicipalFacilitiesWithRoadsideFlag(near)).resolves.toEqual({
      facilities: [item],
      roadsidePublished: expected,
    });
  });

  it('reads no header (an older server) as unknown, and sends the query of the existing reader', async () => {
    const queries: string[] = [];
    server.use(
      http.get(`${BASE}/parking/facilities/nearby`, ({ request }) => {
        queries.push(new URL(request.url).search);
        return HttpResponse.json([item], { headers: { [ROADSIDE_PUBLISHED_HEADER]: 'true' } });
      }),
    );
    const params = { lat: 38.45, lng: 387.5, radius: 1_500, limit: 20 };

    await expect(parkingApi().getNearbyMunicipalFacilitiesWithRoadsideFlag(params)).resolves.toMatchObject({
      roadsidePublished: true,
    });
    // The existing reader keeps its answer: the list alone.
    await expect(parkingApi().getNearbyMunicipalFacilities(params)).resolves.toEqual([item]);
    expect(queries[0]).toBe(queries[1]);
    expect(Object.fromEntries(new URLSearchParams(queries[0]))).toEqual({
      lat: '38.45',
      lng: '27.5',
      limit: '20',
      radiusMeters: '1500',
    });

    server.use(http.get(`${BASE}/parking/facilities/nearby`, () => HttpResponse.json([item])));
    await expect(parkingApi().getNearbyMunicipalFacilitiesWithRoadsideFlag(params)).resolves.toEqual({
      facilities: [item],
      roadsidePublished: null,
    });
  });

  it('names the header as parking-service sends it', () => {
    expect(ROADSIDE_PUBLISHED_HEADER).toBe('X-Parkio-Roadside-Published');
  });
});
