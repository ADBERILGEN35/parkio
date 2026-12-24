import { delay, http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MunicipalFacilityDetailPage } from './MunicipalFacilityDetailPage';
import type { WebAppRuntime } from '@/app/runtime';
import * as openMaps from '@/components/parking/openParkingMaps';
import { parkingKeys } from '@/data/keys';
import { createWebQueryClient } from '@/providers/query-client';
import { makeMunicipalFacility } from '@/test/municipalFixtures';
import { API_BASE, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, withLocale } from '@/test/utils';
import { failNextRead, pressRetry } from '@/test/failedRead';

const FACILITY_ID = '70db58f2-4cca-4010-9315-fa46b30fba1e';

const spotMapBehavior = vi.hoisted(() => ({
  throwOnRender: false,
  lastProps: null as null | {
    latitude: number;
    longitude: number;
    ariaLabel?: string;
    markerPresentation?: string;
  },
  mountCount: 0,
}));

vi.mock('@/components/map/SpotMap', () => ({ SpotMap: StubSpotMap }));

function StubSpotMap(props: {
  latitude: number;
  longitude: number;
  ariaLabel?: string;
  markerPresentation?: string;
}) {
  spotMapBehavior.lastProps = {
    latitude: props.latitude,
    longitude: props.longitude,
    ariaLabel: props.ariaLabel,
    markerPresentation: props.markerPresentation,
  };
  spotMapBehavior.mountCount += 1;
  if (spotMapBehavior.throwOnRender) {
    throw new Error('simulated map render failure');
  }
  return (
    <div
      data-testid="spot-map"
      data-latitude={String(props.latitude)}
      data-longitude={String(props.longitude)}
      aria-label={props.ariaLabel}
    />
  );
}

function renderDetail(
  path: string | { pathname: string; search?: string; state?: unknown },
  options?: { municipalDiscoveryEnabled?: boolean; runtime?: WebAppRuntime },
) {
  return renderWithProviders(
    <Routes>
      <Route
        path="/facilities/:facilityId"
        element={
          <MunicipalFacilityDetailPage
            municipalDiscoveryEnabled={options?.municipalDiscoveryEnabled ?? true}
          />
        }
      />
      <Route path="/map" element={<div>map-page</div>} />
    </Routes>,
    { authRoles: ['USER'], initialEntries: [path], runtime: options?.runtime },
  );
}

function stubFacility(overrides?: Parameters<typeof makeMunicipalFacility>[0]) {
  const facility = makeMunicipalFacility({ id: FACILITY_ID, ...overrides });
  let detailHits = 0;
  let nearbyHits = 0;
  server.use(
    http.get(`${API_BASE}/parking/facilities/${FACILITY_ID}`, () => {
      detailHits += 1;
      return HttpResponse.json(facility);
    }),
    http.get(`${API_BASE}/parking/facilities/nearby`, () => {
      nearbyHits += 1;
      return HttpResponse.json([]);
    }),
  );
  return { facility, getDetailHits: () => detailHits, getNearbyHits: () => nearbyHits };
}

describe('MunicipalFacilityDetailPage (WEB-MUNI-02 / WEB-MUNI-04)', () => {
  beforeEach(() => {
    spotMapBehavior.throwOnRender = false;
    spotMapBehavior.lastProps = null;
    spotMapBehavior.mountCount = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('loads facility detail from GET /parking/facilities/{id}', async () => {
    const { getDetailHits } = stubFacility({
      operatorName: 'İBB',
      capacityTotal: 200,
    });

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-detail')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Konak Otopark' })).toBeInTheDocument();
    expect(screen.getByTestId('facility-kind')).toHaveTextContent('Car park');
    expect(screen.getByTestId('municipal-facility-operator')).toHaveTextContent('İBB');
    expect(screen.getAllByText('OpenStreetMap').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Data source')).toBeInTheDocument();
    expect(screen.queryByText(/38\.423700/)).not.toBeInTheDocument();
    expect(screen.queryByText('Coordinates')).not.toBeInTheDocument();
    expect(screen.queryByText('Field provenance')).not.toBeInTheDocument();
    expect(screen.queryByText('Alan kaynağı')).not.toBeInTheDocument();
    expect(screen.queryByText('ATTRIBUTION')).not.toBeInTheDocument();
    expect(screen.queryByText('COORDINATES')).not.toBeInTheDocument();
    expect(screen.queryByText(/Geofabrik/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/osm-geofabrik-turkey/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to map/i })).toHaveAttribute('href', '/map');

    await waitFor(() => expect(getDetailHits()).toBe(1));
  });

  describe('of a car park that the map has listed (PF-11)', () => {
    const live = (availableSpaces: number) =>
      makeMunicipalFacility({
        id: FACILITY_ID,
        contributingSourceKeys: ['izmir-izum-otoparklar'],
        availabilitySource: 'izmir-izum-otoparklar',
        availabilityFreshness: 'LIVE',
        freshness: 'LIVE',
        availableSpaces,
        capacityTotal: 100,
        lastUpdatedAt: new Date().toISOString(),
        availabilityObservationTimestamp: new Date().toISOString(),
      });

    /** The page after the map: each list holds the car park with its number, read so many seconds ago. */
    function openListed(answer: () => Response | Promise<Response>, ...lists: Array<[available: number, secondsAgo: number]>) {
      const asked = vi.fn();
      server.use(
        http.get(`${API_BASE}/parking/facilities/${FACILITY_ID}`, () => {
          asked();
          return answer();
        }),
      );
      // The app's own client: for it an answer is fresh for a while, and a young list is no answer of this page.
      const queryClient = createWebQueryClient();
      queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: false } });
      const runtime = createTestAppRuntime(queryClient, [`/facilities/${FACILITY_ID}`]);
      lists.forEach(([available, secondsAgo], index) =>
        queryClient.setQueryData(
          parkingKeys.municipalNearby({ lat: 38.4 + index / 100, lng: 27.1, radiusMeters: 3_000 }),
          [makeMunicipalFacility({ id: 'another-car-park' }), live(available)],
          { updatedAt: Date.now() - secondsAgo * 1_000 },
        ),
      );
      renderDetail(`/facilities/${FACILITY_ID}`, { runtime });
      return asked;
    }
    const free = () => screen.getByTestId('municipal-occupancy-available');

    it('shows the newest record of the lists at once, and asks for its own all the same', async () => {
      let answer!: () => void;
      const held = new Promise<void>((resolve) => (answer = resolve));
      const asked = openListed(() => held.then(() => HttpResponse.json(live(12))), [70, 200], [45, 5], [60, 90]);

      expect(screen.getByRole('heading', { name: 'Konak Otopark' })).toBeInTheDocument();
      expect(free()).toHaveTextContent('45');
      expect(screen.queryByTestId('municipal-facility-detail-loading')).not.toBeInTheDocument();
      await waitFor(() => expect(asked).toHaveBeenCalledOnce());

      answer();
      await waitFor(() => expect(free()).toHaveTextContent('12'));
    });

    it('counts the age of the number from when the list was read', () => {
      openListed(() => new Promise(() => undefined), [45, 240]);

      expect(screen.getByTestId('municipal-occupancy-updated')).toHaveTextContent('Updated 4m ago');
    });

    it('waits for the answer where no list holds it', async () => {
      openListed(() => HttpResponse.json(live(12)));

      expect(screen.getByTestId('municipal-facility-detail-loading')).toBeInTheDocument();
      await waitFor(() => expect(free()).toHaveTextContent('12'));
    });

    it('says that a car park is gone when the server no longer has it', async () => {
      openListed(() => HttpResponse.json({ code: 'NOT_FOUND' }, { status: 404 }), [45, 5]);

      expect(await screen.findByTestId('municipal-facility-detail-not-found')).toBeInTheDocument();
      expect(screen.queryByTestId('municipal-facility-detail')).not.toBeInTheDocument();
    });

    it('keeps the record, and says that it may be out of date, when its own answer fails', async () => {
      openListed(() => HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 }), [45, 5]);

      expect(await screen.findByTestId('municipal-facility-refresh-failed')).toBeInTheDocument();
      expect(free()).toHaveTextContent('45');
    });
  });

  // The browser's Back menu goes over several entries at once: from one car park straight to another.
  it('starts afresh when the address names another car park', async () => {
    const OTHER_ID = '70db58f2-4cca-4010-9315-fa46b30fba1f';
    const other = makeMunicipalFacility({ id: OTHER_ID, displayName: 'Alsancak Otopark' });
    stubFacility();
    server.use(
      http.get(`${API_BASE}/parking/facilities/${OTHER_ID}`, () => HttpResponse.json(other)),
      http.post(`${API_BASE}/parking/sessions`, () => delay('infinite')),
    );
    const { router, queryClient } = renderDetail(`/facilities/${FACILITY_ID}`);
    queryClient.setQueryData(parkingKeys.municipalFacility(OTHER_ID), other);
    await userEvent.click(await screen.findByTestId('park-here-at-facility'));
    expect(screen.getByTestId('park-here-at-facility')).toHaveAttribute('aria-busy', 'true');

    await act(() => router.navigate(`/facilities/${OTHER_ID}`));

    expect(screen.getByRole('heading', { name: 'Alsancak Otopark' })).toBeInTheDocument();
    expect(screen.getByTestId('park-here-at-facility')).not.toHaveAttribute('aria-busy');
  });

  it('keeps a loaded facility when a refresh fails, says so and offers a retry', async () => {
    const facility = makeMunicipalFacility({ id: FACILITY_ID });
    let detailHits = 0;
    server.use(
      http.get(`${API_BASE}/parking/facilities/${FACILITY_ID}`, () => {
        detailHits += 1;
        return detailHits === 2
          ? HttpResponse.json({ code: 'SERVICE_UNAVAILABLE', message: 'Unavailable' }, { status: 503 })
          : HttpResponse.json(facility);
      }),
    );
    const { queryClient } = renderDetail(`/facilities/${FACILITY_ID}`);
    expect(await screen.findByRole('heading', { name: 'Konak Otopark' })).toBeInTheDocument();

    // What a refetch on returning to the tab does while the server is failing.
    await act(async () => {
      await queryClient.refetchQueries({ type: 'active' });
    });

    expect(await screen.findByTestId('municipal-facility-refresh-failed')).toHaveTextContent(
      "Couldn't refresh this car park. The occupancy shown may be out of date.",
    );
    expect(screen.getByRole('heading', { name: 'Konak Otopark' })).toBeInTheDocument();
    expect(screen.queryByTestId('municipal-facility-detail-error')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(screen.queryByTestId('municipal-facility-refresh-failed')).not.toBeInTheDocument(),
    );
    expect(detailHits).toBe(3);
  });

  it('renders live İZUM occupancy metrics without OSM static wording', async () => {
    stubFacility({
      contributingSourceKeys: ['izmir-izum-otoparklar'],
      availabilitySource: 'izmir-izum-otoparklar',
      availabilityFreshness: 'LIVE',
      freshness: 'LIVE',
      availableSpaces: 97,
      occupiedSpaces: 323,
      capacityTotal: 420,
      lastUpdatedAt: '2026-08-05T12:00:00Z',
      availabilityObservationTimestamp: '2026-08-05T12:00:00Z',
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
    });
    // The page ages live occupancy against the clock (#669): the observation is 3 minutes old.
    vi.setSystemTime(new Date('2026-08-05T12:03:00Z'));

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-occupancy')).toBeInTheDocument();
    expect(screen.getByTestId('municipal-occupancy-available')).toHaveTextContent('97');
    expect(screen.getByTestId('municipal-occupancy-occupied')).toHaveTextContent('323');
    expect(screen.getByTestId('municipal-occupancy-capacity')).toHaveTextContent('420');
    expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent(/Live occupancy/i);
    expect(screen.getByTestId('municipal-occupancy-updated')).toBeInTheDocument();
    expect(screen.queryByText('Live occupancy is not shared')).not.toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
    expect(screen.queryByText('N/A')).not.toBeInTheDocument();
  });

  it.each([
    ['LIVE', { available: '1,018', occupied: '222', capacity: '1,240' }],
    ['STALE', null],
  ] as const)('groups the numbers of a large car park, %s (LK-17)', async (freshness, tiles) => {
    const observedAt = new Date(Date.now() - 60_000).toISOString();
    stubFacility({
      availableSpaces: 1018,
      occupiedSpaces: 222,
      capacityTotal: 1240,
      freshness,
      availabilityFreshness: freshness,
      lastUpdatedAt: observedAt,
      availabilityObservationTimestamp: observedAt,
    });
    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-availability-copy')).toHaveTextContent('1,240');
    for (const [name, value] of Object.entries(tiles ?? {})) {
      const numbers = screen.getByRole('group', { name: 'Live occupancy metrics' });
      expect(within(numbers).getByTestId(`municipal-occupancy-${name}`)).toHaveTextContent(value);
    }
  });

  it('calls a full car park full (E2E-WB-29)', async () => {
    const observedAt = new Date(Date.now() - 60_000).toISOString();
    stubFacility({
      availableSpaces: 0,
      capacityTotal: 60,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      lastUpdatedAt: observedAt,
      availabilityObservationTimestamp: observedAt,
    });
    const { unmount } = renderDetail(`/facilities/${FACILITY_ID}`);
    const badge = await screen.findByTestId('municipal-full');
    expect(badge).toHaveTextContent('Full');

    // An ageing "full" is no longer certain, and does not look as if it were.
    unmount();
    stubFacility({
      availableSpaces: 0,
      capacityTotal: 60,
      freshness: 'AGING',
      availabilityFreshness: 'AGING',
      lastUpdatedAt: observedAt,
      availabilityObservationTimestamp: observedAt,
    });
    renderDetail(`/facilities/${FACILITY_ID}`);
    expect((await screen.findByTestId('municipal-full')).className).not.toBe(badge.className);
    expect(screen.getByTestId('municipal-occupancy-available')).toHaveTextContent('0');
  });

  it('downgrades live occupancy older than the freshness bound and shows its age (#669)', async () => {
    stubFacility({
      contributingSourceKeys: ['istanbul-ispark-parks'],
      availabilitySource: 'istanbul-ispark-parks',
      availabilityFreshness: 'LIVE',
      freshness: 'LIVE',
      availableSpaces: 45,
      occupiedSpaces: 55,
      capacityTotal: 100,
      lastUpdatedAt: '2026-11-30T10:00:00Z',
      availabilityObservationTimestamp: '2026-11-30T10:00:00Z',
      sourceLabel: 'Istanbul Buyuksehir Belediyesi / ISPARK',
    });
    // The server answers LIVE at 10:01; the page then stays open and no later read succeeds.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-11-30T10:01:00Z'));

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-occupancy')).toBeInTheDocument();
    expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent('Live occupancy');
    server.use(
      http.get(`${API_BASE}/parking/facilities/${FACILITY_ID}`, () =>
        HttpResponse.json({ code: 'SERVICE_UNAVAILABLE', message: 'Unavailable' }, { status: 503 }),
      ),
    );

    await act(async () => {
      vi.setSystemTime(new Date('2026-11-30T10:19:40Z'));
      await vi.advanceTimersByTimeAsync(30_000);
    });

    expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent(
      'Live data temporarily out of date',
    );
    expect(screen.queryByTestId('municipal-occupancy-available')).not.toBeInTheDocument();
    expect(screen.getByTestId('municipal-availability-copy')).toHaveTextContent(
      'The number of free spaces is not known right now',
    );
    expect(screen.getByTestId('municipal-occupancy-updated')).toHaveTextContent('Updated 20m ago');
  });

  it('says how live the occupancy is, the address and each source once (LK-33)', async () => {
    const observedAt = new Date(Date.now() - 60_000).toISOString();
    stubFacility({
      addressText: 'Konak, İzmir',
      displayName: 'Konak Otopark',
      contributingSourceKeys: ['osm-geofabrik-turkey', 'izmir-izum-otoparklar'],
      availableSpaces: 97,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      lastUpdatedAt: observedAt,
      availabilityObservationTimestamp: observedAt,
    });
    renderDetail(`/facilities/${FACILITY_ID}`);

    await screen.findByTestId('municipal-facility-detail');
    for (const text of ['Live occupancy', 'Konak, İzmir', 'OpenStreetMap', 'İzmir Büyükşehir Belediyesi / İZUM']) {
      expect(screen.getAllByText(text)).toHaveLength(1);
    }
  });

  it('does not repeat an address that is the name of the car park (LK-33)', async () => {
    stubFacility({ addressText: ' Konak, İzmir', displayName: null });
    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByRole('heading', { level: 1, name: 'Konak, İzmir' })).toBeInTheDocument();
    expect(screen.getAllByText('Konak, İzmir')).toHaveLength(1);
    expect(screen.queryByText('Address')).not.toBeInTheDocument();
  });

  it('keeps the retry of a car park that never loaded on screen: only a press asks again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let hits = 0;
    server.use(
      http.get(`${API_BASE}/parking/facilities/${FACILITY_ID}`, () => {
        hits += 1;
        return HttpResponse.json({ code: 'SERVICE_UNAVAILABLE', message: 'Unavailable' }, { status: 503 });
      }),
    );
    renderDetail(`/facilities/${FACILITY_ID}`);
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 5_000 });
    retry.focus();
    const asked = hits;

    await act(async () => void (await vi.advanceTimersByTimeAsync(65_000)));
    expect(hits).toBe(asked);
    expect(retry).toHaveFocus();
  });

  it('asks again while it stays open, and stops once the car park is gone (WM-20)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let hits = 0;
    const observedAt = new Date().toISOString();
    server.use(
      http.get(`${API_BASE}/parking/facilities/${FACILITY_ID}`, () => {
        hits += 1;
        if (hits === 3) return HttpResponse.json({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 });
        return HttpResponse.json(
          makeMunicipalFacility({
            id: FACILITY_ID,
            contributingSourceKeys: ['izmir-izum-otoparklar'],
            availabilitySource: 'izmir-izum-otoparklar',
            availabilityFreshness: 'LIVE',
            freshness: 'LIVE',
            availableSpaces: hits === 1 ? 45 : 12,
            capacityTotal: 100,
            lastUpdatedAt: observedAt,
            availabilityObservationTimestamp: observedAt,
          }),
        );
      }),
    );
    renderDetail(`/facilities/${FACILITY_ID}`);
    expect(await screen.findByTestId('municipal-occupancy-available')).toHaveTextContent('45');

    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    await pass(30_000);
    await waitFor(() => expect(screen.getByTestId('municipal-occupancy-available')).toHaveTextContent('12'));

    await pass(30_000);
    expect(await screen.findByTestId('municipal-facility-detail-not-found')).toBeInTheDocument();
    await pass(90_000);
    expect(hits).toBe(3);
  });

  it('renders OSM static occupancy copy without inventing free spaces', async () => {
    stubFacility({
      availableSpaces: null,
      occupiedSpaces: null,
      capacityTotal: 120,
      contributingSourceKeys: ['osm-geofabrik-turkey'],
    });

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-availability-copy')).toHaveTextContent(
      'Live occupancy is not shared',
    );
    expect(screen.queryByTestId('municipal-occupancy-available')).not.toBeInTheDocument();
    expect(screen.queryByTestId('municipal-occupancy-occupied')).not.toBeInTheDocument();
    expect(screen.queryByText(/ETA|traffic|directions/i)).not.toBeInTheDocument();
  });

  it.each([
    ['osm-geofabrik-turkey', 'Car park', 'Car park'],
    ['izmir-izum-otoparklar', 'Municipal parking', 'Municipal parking facility'],
  ])('calls a car park from %s "%s" (LK-26)', async (source, kind, name) => {
    stubFacility({ contributingSourceKeys: [source], displayName: null, addressText: null });
    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(name);
    expect(screen.getByTestId('facility-kind')).toHaveTextContent(new RegExp(`${kind}$`));
    expect(screen.getByTestId('spot-map')).toHaveAttribute(
      'aria-label',
      source.startsWith('osm') ? `Map: ${name}` : `Map of municipal parking facility: ${name}`,
    );
  });

  it.each([
    ['UNKNOWN', 'help'],
    ['PERMISSIVE', 'lock_open'],
    ['CUSTOMERS', 'lock'],
  ] as const)('puts no padlock beside an access that nobody knows: %s (DQ-14)', async (accessClassification, icon) => {
    stubFacility({ accessClassification });
    renderDetail(`/facilities/${FACILITY_ID}`);
    const access = await screen.findByTestId('municipal-access-restriction');
    expect(access.querySelector('[aria-hidden]')?.textContent).toBe(icon);
  });

  it('says how many places a car park has without a reading (DQ-8)', async () => {
    stubFacility({ capacityTotal: 888 });
    renderDetail(`/facilities/${FACILITY_ID}`);
    expect(await screen.findByTestId('municipal-availability-copy')).toHaveTextContent(
      'Live occupancy is not shared · Capacity: 888',
    );
  });

  it('calls a gap of weeks no longer temporary (DQ-12)', async () => {
    const observedAt = new Date(Date.now() - 43 * 24 * 60 * 60_000).toISOString();
    stubFacility({
      contributingSourceKeys: ['izmir-izum-otoparklar'],
      freshness: 'STALE',
      availabilityFreshness: 'STALE',
      lastUpdatedAt: observedAt,
      availabilityObservationTimestamp: observedAt,
    });
    renderDetail(`/facilities/${FACILITY_ID}`);
    expect(await screen.findByTestId('municipal-occupancy-status')).toHaveTextContent(
      'The city is not sending data for this car park',
    );
    expect(screen.getByTestId('municipal-occupancy-updated')).toHaveTextContent('Updated 43d ago');
  });

  it('says that a car park is closed in place of its access and occupancy (DQ-1)', async () => {
    const observedAt = new Date(Date.now() - 60_000).toISOString();
    stubFacility({
      contributingSourceKeys: ['izmir-izum-otoparklar'],
      openState: 'CLOSED',
      lastUpdatedAt: observedAt,
      availabilityObservationTimestamp: observedAt,
    });
    renderDetail(`/facilities/${FACILITY_ID}`);
    expect(await screen.findByTestId('municipal-closed')).toHaveTextContent('Closed now');
    expect(screen.queryByTestId('municipal-access-restriction')).not.toBeInTheDocument();
    expect(screen.queryByTestId('municipal-occupancy-status')).not.toBeInTheDocument();
    expect(screen.getByTestId('municipal-availability-copy').textContent).toBe('Capacity: 120');
  });

  it('says how old the list of the city is (DQ-4)', async () => {
    stubFacility({ sourceListDate: '2022-11-28', operatorName: 'İZELMAN A.Ş.' });
    renderDetail(`/facilities/${FACILITY_ID}`);
    expect(await screen.findByTestId('municipal-occupancy-status')).toHaveTextContent('City list, November 2022');
    // Said again only beside hours or a payment: the operator alone does not grow old.
    expect(screen.getByTestId('municipal-facility-info')).not.toHaveTextContent('City list');
  });

  it('gives the credits of the data beside its sources (DQ-13)', async () => {
    stubFacility();
    renderDetail(`/facilities/${FACILITY_ID}`);
    expect(await screen.findByTestId('municipal-facility-source')).toHaveTextContent('Data sources and licences');
  });

  it('says when it is open and whether it costs something, with the age of the list it comes from (question a)', async () => {
    stubFacility({
      openingHours: { opens: '07:00', closes: '23:00' },
      paid: false,
      sourceListDate: '2022-11-28',
    });
    renderDetail(`/facilities/${FACILITY_ID}`);

    const info = await screen.findByTestId('municipal-facility-info');
    expect(within(info).getByText('Opening hours').nextElementSibling).toHaveTextContent(/^07:00–23:00$/);
    expect(within(info).getByText('Payment').nextElementSibling).toHaveTextContent('Free, according to the city');
    expect(info).toHaveTextContent('City list, November 2022');
  });

  it('does not call a closed car park open around the clock (question a)', async () => {
    const now = new Date().toISOString();
    stubFacility({
      openState: 'CLOSED',
      openAroundTheClock: true,
      firstFreeMinutes: 0,
      lastUpdatedAt: now,
      availabilityObservationTimestamp: now,
    });
    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-closed')).toHaveTextContent('Closed now');
    expect(screen.queryByTestId('municipal-facility-info')).not.toBeInTheDocument();
  });

  it.each([
    ['tr', 'Bilgiler yanlış mı? Bize yazın: info@parkio.dev', 'Otopark bilgisi: Çankaya & Konak'],
    ['en', 'Is something wrong here? Write to us: info@parkio.dev', 'Car park information: Çankaya & Konak'],
  ] as const)('leads to a mail that names this car park, %s (PG-22)', async (locale, name, subject) => {
    await withLocale(locale);
    stubFacility({ displayName: 'Çankaya & Konak' });
    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByRole('link', { name })).toHaveAttribute(
      'href',
      `mailto:info@parkio.dev?subject=${encodeURIComponent(`${subject} (${FACILITY_ID})`)}`,
    );
  });

  it('hides optional facility info and contact when values are absent', async () => {
    stubFacility({
      facilityType: 'UNKNOWN',
      operatorName: null,
      addressText: null,
      displayName: 'Nameless Lot',
    });

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-detail')).toBeInTheDocument();
    expect(screen.queryByTestId('municipal-facility-info')).not.toBeInTheDocument();
    expect(screen.queryByText('Unknown')).not.toBeInTheDocument();
    expect(screen.queryByText('Phone')).not.toBeInTheDocument();
    expect(screen.queryByText('Website')).not.toBeInTheDocument();
    expect(screen.queryByText('Opening hours')).not.toBeInTheDocument();
    expect(screen.queryByText('Pricing')).not.toBeInTheDocument();
  });

  it('names the kind only of a car park along a street: the badge says the rest', async () => {
    stubFacility({ facilityType: 'ON_STREET' });

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-type')).toHaveTextContent('Facility type: On-street');
  });

  it('shows the distance the map handed over, and links back to the map as it was left', async () => {
    stubFacility({ addressText: 'Konak, İzmir', displayName: 'Konak Otopark' });

    renderDetail({
      pathname: `/facilities/${FACILITY_ID}`,
      state: { distanceMeters: 650, mapSearch: '?lat=38.46&lng=27.21&place=Bornova' },
    });

    expect(await screen.findByTestId('municipal-facility-distance')).toHaveTextContent('Distance: 650 m');
    expect(screen.getByTestId('municipal-facility-address')).toHaveTextContent('Konak, İzmir');
    // Once each on the page, in its header (LK-33).
    expect(screen.getAllByText(/650/)).toHaveLength(1);
    expect(screen.getAllByText('Car park')).toHaveLength(1);
    expect(within(screen.getByTestId('municipal-facility-header')).getByText('Car park')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to map/i })).toHaveAttribute(
      'href',
      '/map?lat=38.46&lng=27.21&place=Bornova',
    );
  });

  it('shows no distance for a distance written into the link', async () => {
    stubFacility({ addressText: 'Konak, İzmir', displayName: 'Konak Otopark' });

    // Whoever opens a shared link is somewhere else than the person who sent it.
    renderDetail(`/facilities/${FACILITY_ID}?d=650`);

    expect(await screen.findByTestId('municipal-facility-address')).toHaveTextContent('Konak, İzmir');
    expect(screen.queryByTestId('municipal-facility-distance')).not.toBeInTheDocument();
    expect(screen.queryByText(/650/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to map/i })).toHaveAttribute('href', '/map');
  });

  it.each(['izmir-izum-otoparklar', 'istanbul-ispark-parks'])('renders stale %s retained values without live occupancy', async (source) => {
    stubFacility({
      contributingSourceKeys: [source],
      availabilitySource: source,
      availableSpaces: 17,
      occupiedSpaces: 183,
      freshness: 'STALE',
      availabilityFreshness: 'STALE',
      capacityTotal: 200,
    });

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-availability-copy')).toHaveTextContent(
      /The number of free spaces is not known right now/,
    );
    expect(screen.queryByText('Live occupancy is not shared')).not.toBeInTheDocument();
  });

  it('renders location map and marker for valid coordinates', async () => {
    const mapsSpy = vi.spyOn(openMaps, 'openParkingLocationInMaps');
    const { facility, getDetailHits, getNearbyHits } = stubFacility({
      contributingSourceKeys: ['izmir-izum-otoparklar'],
    });

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-location')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Location' })).toBeInTheDocument();
    const map = screen.getByTestId('spot-map');
    expect(map).toHaveAttribute('data-latitude', String(facility.latitude));
    expect(map).toHaveAttribute('data-longitude', String(facility.longitude));
    expect(map).toHaveAttribute(
      'aria-label',
      'Map of municipal parking facility: Konak Otopark',
    );
    expect(spotMapBehavior.lastProps?.markerPresentation).toBe('municipal');
    expect(spotMapBehavior.mountCount).toBe(1);
    expect(mapsSpy).not.toHaveBeenCalled();

    await waitFor(() => expect(getDetailHits()).toBe(1));
    expect(getNearbyHits()).toBe(0);
  });

  it('calls openParkingLocationInMaps with facility coordinates', async () => {
    const mapsSpy = vi.spyOn(openMaps, 'openParkingLocationInMaps').mockReturnValue(true);
    const { facility } = stubFacility();
    const user = userEvent.setup();

    renderDetail(`/facilities/${FACILITY_ID}`);
    const openBtn = await screen.findByTestId('municipal-facility-open-in-maps');
    expect(openBtn).toHaveAccessibleName(/^Open in maps: opens the facility's location/);

    await user.click(openBtn);
    expect(mapsSpy).toHaveBeenCalledExactlyOnceWith(facility.latitude, facility.longitude);
  });

  it('supports keyboard activation of open-in-maps', async () => {
    const mapsSpy = vi.spyOn(openMaps, 'openParkingLocationInMaps').mockReturnValue(true);
    const user = userEvent.setup();
    stubFacility();

    renderDetail(`/facilities/${FACILITY_ID}`);
    const openBtn = await screen.findByTestId('municipal-facility-open-in-maps');
    openBtn.focus();
    expect(openBtn).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(mapsSpy).toHaveBeenCalledOnce();
  });

  it('hides map and open-in-maps for invalid latitude', async () => {
    stubFacility({ latitude: 95, longitude: 27.1428 });

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-detail')).toBeInTheDocument();
    expect(screen.getByTestId('municipal-facility-location-unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('spot-map')).not.toBeInTheDocument();
    expect(screen.queryByTestId('municipal-facility-open-in-maps')).not.toBeInTheDocument();
    expect(spotMapBehavior.mountCount).toBe(0);
  });

  it('hides map and open-in-maps for invalid longitude', async () => {
    stubFacility({ latitude: 38.4237, longitude: 200 });

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-location-unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('spot-map')).not.toBeInTheDocument();
    expect(screen.queryByTestId('municipal-facility-open-in-maps')).not.toBeInTheDocument();
  });

  it('shows location unavailable for non-finite coordinates', async () => {
    stubFacility({ latitude: Number.NaN, longitude: 27.1428 });

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-location-unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('spot-map')).not.toBeInTheDocument();
    expect(screen.getByTestId('municipal-facility-location-unavailable')).toHaveTextContent(
      /Location isn't available/i,
    );
  });

  it('keeps textual detail and open-in-maps when the map fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    spotMapBehavior.throwOnRender = true;
    const mapsSpy = vi.spyOn(openMaps, 'openParkingLocationInMaps').mockReturnValue(true);
    const user = userEvent.setup();
    stubFacility();

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-detail')).toBeInTheDocument();
    expect(await screen.findByTestId('map-unavailable')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Konak Otopark' })).toBeInTheDocument();
    expect(screen.queryByTestId('spot-map')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('municipal-facility-open-in-maps'));
    expect(mapsSpy).toHaveBeenCalledOnce();
  });

  // A failed file load ends in the same boundary (lazyMaps.test).
  it.each(['throwOnRender'] as const)(
    'keeps textual detail and offers a retry in the map box (%s, D955-02)',
    async (failure) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      spotMapBehavior[failure] = true;
      stubFacility();

      renderDetail(`/facilities/${FACILITY_ID}`);

      expect(await screen.findByTestId('municipal-facility-detail')).toBeInTheDocument();
      expect(await screen.findByTestId('map-unavailable')).toHaveTextContent('The map could not load.');
      expect(screen.getByRole('heading', { name: 'Konak Otopark' })).toBeInTheDocument();
      expect(screen.getByTestId('municipal-facility-open-in-maps')).toBeInTheDocument();

      spotMapBehavior[failure] = false;
      await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByTestId('spot-map')).toBeInTheDocument();
    },
  );

  it('does not render location map UI when discovery flag is off', async () => {
    let detailHits = 0;
    server.use(
      http.get(`${API_BASE}/parking/facilities/${FACILITY_ID}`, () => {
        detailHits += 1;
        return HttpResponse.json(makeMunicipalFacility({ id: FACILITY_ID }));
      }),
    );

    renderDetail(`/facilities/${FACILITY_ID}`, { municipalDiscoveryEnabled: false });

    expect(await screen.findByTestId('municipal-facility-detail-disabled')).toBeInTheDocument();
    expect(screen.queryByTestId('municipal-facility-location')).not.toBeInTheDocument();
    expect(screen.queryByTestId('spot-map')).not.toBeInTheDocument();
    expect(detailHits).toBe(0);
    expect(spotMapBehavior.mountCount).toBe(0);
  });

  it('does not mount map while loading', async () => {
    server.use(
      http.get(`${API_BASE}/parking/facilities/${FACILITY_ID}`, async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return HttpResponse.json(makeMunicipalFacility({ id: FACILITY_ID }));
      }),
    );

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(screen.getByTestId('municipal-facility-detail-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('spot-map')).not.toBeInTheDocument();
    expect(await screen.findByTestId('municipal-facility-detail')).toBeInTheDocument();
    expect(screen.getByTestId('spot-map')).toBeInTheDocument();
  });

  it('does not mount map on 404', async () => {
    server.use(
      http.get(`${API_BASE}/parking/facilities/${FACILITY_ID}`, () =>
        HttpResponse.json({ code: 'NOT_FOUND' }, { status: 404 }),
      ),
    );

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-detail-not-found')).toBeInTheDocument();
    expect(screen.queryByTestId('spot-map')).not.toBeInTheDocument();
    expect(spotMapBehavior.mountCount).toBe(0);
  });

  it('does not mount map on network error', async () => {
    server.use(
      http.get(`${API_BASE}/parking/facilities/${FACILITY_ID}`, () =>
        HttpResponse.json({ code: 'INTERNAL' }, { status: 500 }),
      ),
    );

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-detail-error')).toBeInTheDocument();
    expect(screen.queryByTestId('spot-map')).not.toBeInTheDocument();
    expect(spotMapBehavior.mountCount).toBe(0);
  });

  it('rejects invalid facility ids without calling the API', async () => {
    let detailHits = 0;
    server.use(
      http.get(`${API_BASE}/parking/facilities/:id`, () => {
        detailHits += 1;
        return HttpResponse.json(makeMunicipalFacility());
      }),
    );

    renderDetail('/facilities/not-a-uuid');

    expect(await screen.findByTestId('municipal-facility-detail-invalid')).toBeInTheDocument();
    expect(detailHits).toBe(0);
    expect(spotMapBehavior.mountCount).toBe(0);
  });

  it('renders Turkish location strings', async () => {
    await withLocale('tr');
    stubFacility();

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByRole('heading', { name: 'Konum' })).toBeInTheDocument();
    expect(screen.getByTestId('municipal-facility-open-in-maps')).toHaveTextContent('Haritalarda aç');
  });

  it('renders English location strings', async () => {
    await withLocale('en');
    stubFacility();

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByRole('heading', { name: 'Location' })).toBeInTheDocument();
    expect(screen.getByTestId('municipal-facility-open-in-maps')).toHaveTextContent('Open in maps');
  });

  it('shows multi-source labels in deterministic order on detail page', async () => {
    stubFacility({
      contributingSourceKeys: ['osm-geofabrik-turkey', 'izmir-izum-otoparklar'],
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
    });

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-detail')).toBeInTheDocument();
    expect(screen.getByText('Data sources')).toBeInTheDocument();
    const sourceList = screen.getByTestId('municipal-facility-source-list');
    expect(sourceList).toHaveTextContent('İzmir Büyükşehir Belediyesi / İZUM');
    expect(sourceList).toHaveTextContent('OpenStreetMap');
    expect(sourceList.textContent?.indexOf('İzmir')).toBeLessThan(
      sourceList.textContent?.indexOf('OpenStreetMap') ?? -1,
    );
  });

  it('does not invent availability fields on the detail page', async () => {
    stubFacility({ availableSpaces: null, occupiedSpaces: null, capacityTotal: null });

    renderDetail(`/facilities/${FACILITY_ID}`);

    expect(await screen.findByTestId('municipal-facility-detail')).toBeInTheDocument();
    expect(screen.getByText('Live occupancy is not shared')).toBeInTheDocument();
    expect(screen.queryByText(/ETA|traffic|directions/i)).not.toBeInTheDocument();
  });
});

describe('MunicipalFacilityDetailPage after a failed read (E2E-WE-41)', () => {
  it('offers a retry that refetches the car park', async () => {
    stubFacility();
    failNextRead(`/parking/facilities/${FACILITY_ID}`);
    renderDetail(`/facilities/${FACILITY_ID}`);

    await pressRetry();
    expect(await screen.findByRole('heading', { name: 'Konak Otopark' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
