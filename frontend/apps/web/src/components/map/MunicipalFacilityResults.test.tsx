import type { ComponentProps } from 'react';
import type { MunicipalFacility, MunicipalFacilityNearbyParams } from '@parkio/types';
import { fireEvent, screen, within } from '@testing-library/react';
import type { UseQueryResult } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { describe, expect, it, vi } from 'vitest';
import { MunicipalFacilityResults } from './MunicipalFacilityResults';
import { EMPTY_MUNICIPAL_FILTERS } from '@/lib/spotDiscovery';
import { makeMunicipalFacility } from '@/test/municipalFixtures';
import { renderWithProviders, withLocale } from '@/test/utils';

const scrollIntoList = vi.hoisted(() => vi.fn());
vi.mock('@/components/map/scrollIntoList', () => ({ scrollIntoList }));

function queryResult(
  partial: Partial<UseQueryResult<MunicipalFacility[], Error>>,
): UseQueryResult<MunicipalFacility[], Error> {
  return {
    data: undefined,
    error: null,
    isError: false,
    isPending: false,
    isSuccess: false,
    status: 'pending',
    fetchStatus: 'idle',
    refetch: vi.fn(),
    ...partial,
  } as UseQueryResult<MunicipalFacility[], Error>;
}

const params: MunicipalFacilityNearbyParams = {
  lat: 38.4237,
  lng: 27.1428,
  radiusMeters: 5000,
};

const RAW_OSM_SOURCE_LABEL = 'OpenStreetMap contributors / Geofabrik GmbH';

function renderResults(
  overrides: Partial<ComponentProps<typeof MunicipalFacilityResults>> = {},
) {
  const facility = makeMunicipalFacility({ id: 'fac-9', latitude: 38.42, longitude: 27.14 });
  return renderWithProviders(
    <MunicipalFacilityResults
      search={queryResult({ isSuccess: true, status: 'success', data: [facility] })}
      params={params}
      facilities={[facility]}
      totalCount={1}
      filters={EMPTY_MUNICIPAL_FILTERS}
      onFiltersChange={() => undefined}
      availableSourceLabels={[RAW_OSM_SOURCE_LABEL]}
      availableFacilityTypes={['OFF_STREET']}
      selectedId={null}
      onSelect={() => undefined}
      {...overrides}
    />,
  );
}

describe('MunicipalFacilityResults', () => {
  it('shows loading state', () => {
    renderResults({
      search: queryResult({ isPending: true, status: 'pending' }),
      facilities: [],
      totalCount: 0,
    });
    expect(screen.getByTestId('municipal-facility-loading')).toBeInTheDocument();
  });

  it('shows empty state with searched radius and expand action', () => {
    const onRadius = vi.fn();
    renderResults({
      search: queryResult({ isSuccess: true, status: 'success', data: [] }),
      facilities: [],
      totalCount: 0,
      params: { lat: 38.4237, lng: 27.1428, radiusMeters: 5000 },
      radiusMeters: 5000,
      onRadiusMetersChange: onRadius,
    });
    expect(screen.getByTestId('municipal-facility-empty')).toBeInTheDocument();
    expect(screen.getByText('No municipal facilities nearby')).toBeInTheDocument();
    // The whole sentence: the spots' list can stand above this one or be switched off (WM-14).
    expect(screen.getByText('No official parking facilities found within 5 km.')).toBeInTheDocument();
    expect(screen.getByTestId('municipal-radius-active')).toHaveTextContent(/5 km/i);
    fireEvent.click(screen.getByTestId('municipal-radius-expand'));
    expect(onRadius).toHaveBeenCalledWith(10_000);
  });

  it('does not offer expansion at the API maximum radius', () => {
    renderResults({
      search: queryResult({ isSuccess: true, status: 'success', data: [] }),
      facilities: [],
      totalCount: 0,
      params: { lat: 38.42, lng: 27.14, radiusMeters: 50_000 },
      radiusMeters: 50_000,
      onRadiusMetersChange: vi.fn(),
    });
    expect(screen.getByTestId('municipal-facility-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('municipal-radius-expand')).not.toBeInTheDocument();
  });

  it('shows error state separately from empty', () => {
    renderResults({
      search: queryResult({
        isError: true,
        status: 'error',
        error: new Error('boom'),
      }),
      facilities: [],
      totalCount: 0,
    });
    expect(screen.getByTestId('municipal-facility-error')).toBeInTheDocument();
    expect(screen.queryByTestId('municipal-facility-empty')).not.toBeInTheDocument();
    expect(screen.queryByTestId('municipal-facility-loading')).not.toBeInTheDocument();
  });

  it('lists facilities and selects on click', () => {
    const onSelect = vi.fn();
    const facility = makeMunicipalFacility({ id: 'fac-9', latitude: 38.42, longitude: 27.14 });
    renderResults({
      search: queryResult({ isSuccess: true, status: 'success', data: [facility] }),
      facilities: [facility],
      totalCount: 1,
      selectedId: null,
      onSelect,
    });
    fireEvent.click(screen.getByTestId('municipal-facility-result'));
    expect(onSelect).toHaveBeenCalledWith('fac-9');
  });

  // As the card of the same car park says it (LK-26).
  it.each([
    ['a municipality', 'izmir-izum-otoparklar', 'Municipal parking', 'Municipal parking facility'],
    ['OpenStreetMap alone', 'osm-geofabrik-turkey', 'Car park', 'Car park'],
  ])('names a row known from %s', (_, source, kind, nameless) => {
    const facilities = [
      makeMunicipalFacility({ id: 'fac-named', contributingSourceKeys: [source] }),
      makeMunicipalFacility({ id: 'fac-nameless', contributingSourceKeys: [source], displayName: null, addressText: null }),
    ];
    renderResults({
      search: queryResult({ isSuccess: true, status: 'success', data: facilities }),
      facilities,
      totalCount: 2,
    });
    const names = screen.getAllByTestId('municipal-facility-result').map((row) => row.getAttribute('aria-label'));
    expect(names[0]).toMatch(new RegExp(`^${kind}: Konak Otopark, `));
    expect(names[1]).toMatch(new RegExp(`^${kind}: ${nameless}, `));
  });

  it('tells the number of car parks of an answer once, and that there are none once (AY-5)', () => {
    const speaking = (container: HTMLElement) =>
      [...container.querySelectorAll('[role="status"], [aria-live="polite"]')]
        .map((region) => region.textContent)
        .filter(Boolean);

    const waiting = renderResults({ search: queryResult({ isPending: true }), facilities: [], totalCount: 0 });
    // Already there and still silent: a status that comes with its text is not read out everywhere.
    expect(waiting.container.querySelector('[aria-live="polite"]')).toBeEmptyDOMElement();
    waiting.unmount();

    const found = renderResults();
    expect(speaking(found.container)).toEqual(['1 municipal facility shown after filters']);
    found.unmount();

    const none = renderResults({
      search: queryResult({ isSuccess: true, status: 'success', data: [] }),
      facilities: [],
      totalCount: 0,
    });
    expect(speaking(none.container)).toEqual([expect.stringMatching(/^No municipal facilities nearby/)]);
  });

  it.each([
    ['en', 'PRIVATE', 'Private'],
    ['en', 'CUSTOMERS', 'Customers only'],
    ['tr', 'CUSTOMERS', 'Yalnızca müşteriler'],
  ] as const)('says in the name of a row who may park there, %s %s (AY-9)', async (locale, accessClassification, access) => {
    await withLocale(locale);
    const facility = makeMunicipalFacility({ accessClassification });
    renderResults({ search: queryResult({ data: [facility], isSuccess: true }), facilities: [facility] });
    expect(screen.getByTestId('municipal-facility-result').getAttribute('aria-label')).toMatch(
      new RegExp(`, ${access}$`),
    );
  });

  describe('an answer without car parks (PG-7)', () => {
    const none = {
      search: queryResult({ isSuccess: true, status: 'success', data: [] }),
      facilities: [],
      totalCount: 0,
      onRadiusMetersChange: () => undefined,
    };

    it('names the cities with car parks and leads to one, far from both', () => {
      const onShowCoveredCity = vi.fn();
      renderResults({ ...none, params: { lat: 39.9334, lng: 32.8597, radiusMeters: 5000 }, onShowCoveredCity });

      expect(screen.getByTestId('municipal-facility-empty')).toHaveTextContent(
        'Car park information covers Izmir and Istanbul for now.',
      );
      // A wider search would find nothing there either.
      expect(screen.queryByTestId('municipal-radius-expand')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Show Izmir' }));
      expect(onShowCoveredCity).toHaveBeenCalledOnce();
    });

    it('says it in Turkish', async () => {
      await withLocale('tr');
      renderResults({
        ...none,
        params: { lat: 39.9334, lng: 32.8597, radiusMeters: 5000 },
        onShowCoveredCity: () => undefined,
      });
      expect(screen.getByTestId('municipal-facility-empty')).toHaveTextContent(
        'Otopark bilgileri şimdilik İzmir ve İstanbul için var.',
      );
      expect(screen.getByRole('button', { name: "İzmir'i göster" })).toBeInTheDocument();
    });

    it('offers the wider search near a covered city, and the cities only when nothing wider is left', () => {
      const { unmount } = renderResults({ ...none, onShowCoveredCity: () => undefined });
      expect(screen.getByTestId('municipal-radius-expand')).toBeInTheDocument();
      expect(screen.queryByText(/covers Izmir and Istanbul/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Show Izmir' })).not.toBeInTheDocument();
      unmount();

      renderResults({
        ...none,
        params: { ...params, radiusMeters: 50_000 },
        radiusMeters: 50_000,
        onShowCoveredCity: () => undefined,
      });
      expect(screen.queryByTestId('municipal-radius-expand')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show Izmir' })).toBeInTheDocument();
    });
  });

  it('names the source of a street in its row and on its filter, in Turkish (DQ-11)', async () => {
    await withLocale('tr');
    const street = makeMunicipalFacility({
      facilityType: 'ON_STREET',
      contributingSourceKeys: ['izelman-roadside-parking'],
      sourceLabel: 'İZELMAN roadside',
    });
    renderResults({
      search: queryResult({ data: [street], isSuccess: true }),
      facilities: [street],
      totalCount: 1,
      availableSourceLabels: ['İZELMAN roadside'],
    });

    const name = 'İzmir Büyükşehir Belediyesi / İZELMAN (yol kenarı)';
    expect(screen.getByTestId('municipal-facility-result')).toHaveTextContent(name);
    expect(screen.getByTestId('municipal-filter-source')).toHaveTextContent(name);
  });

  it('renders filter chips and announces filter state', () => {
    renderResults();
    expect(screen.getByTestId('municipal-facility-filters')).toBeInTheDocument();
    expect(screen.getByTestId('municipal-filter-availability-available')).toBeInTheDocument();
    expect(screen.getByTestId('municipal-filter-source')).toHaveTextContent('OpenStreetMap');
    expect(screen.getByTestId('municipal-filter-type-OFF_STREET')).toBeInTheDocument();
    expect(screen.getByTestId('municipal-filter-provenance')).toBeInTheDocument();
    expect(screen.getByText(/^1 municipal facility shown after filters$/)).toBeInTheDocument();
  });

  it('shows canonical source on list cards without raw backend strings', () => {
    renderResults();
    expect(screen.getByTestId('municipal-facility-result')).toHaveTextContent('OpenStreetMap');
    expect(screen.queryByText(/Geofabrik/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/osm-geofabrik-turkey/i)).not.toBeInTheDocument();
  });

  it('toggles availability and source filters', () => {
    const onFiltersChange = vi.fn();
    renderResults({ onFiltersChange });

    fireEvent.click(screen.getByTestId('municipal-filter-availability-unknown'));
    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({ availability: 'unknown' }),
    );

    fireEvent.click(screen.getByTestId('municipal-filter-source'));
    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({ sourceLabels: [RAW_OSM_SOURCE_LABEL] }),
    );

    fireEvent.click(screen.getByTestId('municipal-filter-type-OFF_STREET'));
    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({ facilityTypes: ['OFF_STREET'] }),
    );

    fireEvent.click(screen.getByTestId('municipal-filter-provenance'));
    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({ provenanceOnly: true }),
    );
  });

  it('shows filtered-empty state and clear control when filters hide all', () => {
    const onFiltersChange = vi.fn();
    renderResults({
      facilities: [],
      totalCount: 2,
      filters: { ...EMPTY_MUNICIPAL_FILTERS, availability: 'available' },
      onFiltersChange,
    });
    expect(screen.getByTestId('municipal-facility-filtered-empty')).toBeInTheDocument();
    expect(screen.getByText('Facilities: 0 of 2')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('municipal-filter-clear'));
    expect(onFiltersChange).toHaveBeenCalledWith(EMPTY_MUNICIPAL_FILTERS);
  });

  it('keeps a marker-driven selected facility in view accessibly', () => {
    scrollIntoList.mockClear();
    const facility = makeMunicipalFacility({
      id: 'fac-9',
      latitude: 38.42,
      longitude: 27.14,
      displayName: 'Hatay Katli Pazaryeri',
    });
    renderResults({
      search: queryResult({ isSuccess: true, status: 'success', data: [facility] }),
      facilities: [facility],
      totalCount: 1,
      selectedId: 'fac-9',
      selectionFromMap: true,
    });

    const row = screen.getByTestId('municipal-facility-result');
    expect(row).toHaveAttribute('aria-pressed', 'true');
    // Inside its own list: the whole page must not move with it.
    expect(scrollIntoList).toHaveBeenCalledWith(row.closest('li'));
  });

  it('shows live vs static occupancy summary without raw source keys', () => {
    const osm = makeMunicipalFacility({ id: 'fac-osm' });
    const izum = makeMunicipalFacility({
      id: 'fac-izum',
      contributingSourceKeys: ['izmir-izum-otoparklar'],
      availableSpaces: 5,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
    });
    renderResults({
      search: queryResult({ isSuccess: true, status: 'success', data: [osm, izum] }),
      facilities: [osm, izum],
      totalCount: 2,
      availableSourceLabels: [RAW_OSM_SOURCE_LABEL, 'Izmir Buyuksehir Belediyesi / IZUM'],
    });
    expect(screen.getByTestId('municipal-occupancy-summary')).toHaveTextContent(
      /Facilities: 2 · 1 live occupancy · 1 without live data/,
    );
    expect(screen.queryByText(/osm-geofabrik-turkey/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/izmir-izum-otoparklar/i)).not.toBeInTheDocument();
  });

  it('has no automated accessibility violations in the success state', async () => {
    const { container } = renderResults();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('does not force list scroll for list-origin selection', () => {
    scrollIntoList.mockClear();

    renderResults({ selectedId: 'fac-9', selectionFromMap: false });

    expect(scrollIntoList).not.toHaveBeenCalled();
  });

  it('shows capped notice and reduce-radius action that changes the search radius', () => {
    const onRadius = vi.fn();
    const facilities = Array.from({ length: 100 }, (_, i) =>
      makeMunicipalFacility({ id: `fac-${i}`, latitude: 38.42, longitude: 27.14 }),
    );
    renderResults({
      search: queryResult({ isSuccess: true, status: 'success', data: facilities }),
      params: { lat: 38.4237, lng: 27.1428, radiusMeters: 5000, limit: 100 },
      radiusMeters: 5000,
      onRadiusMetersChange: onRadius,
      facilities,
      totalCount: 100,
      resultsCapped: true,
    });
    expect(screen.getByTestId('municipal-results-capped')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('municipal-radius-reduce'));
    expect(onRadius).toHaveBeenCalledWith(3000);
  });

  it('radius select change invokes radius callback for API continuation', () => {
    const onRadius = vi.fn();
    renderResults({
      radiusMeters: 5000,
      onRadiusMetersChange: onRadius,
      params: { lat: 38.4237, lng: 27.1428, radiusMeters: 5000, limit: 100 },
    });
    fireEvent.change(screen.getByTestId('municipal-radius-select'), {
      target: { value: '2000' },
    });
    expect(onRadius).toHaveBeenCalledWith(2000);
  });
  it('keeps cached facilities and says the refresh failed when a refetch fails (#669)', () => {
    const refetch = vi.fn();
    const facility = makeMunicipalFacility({ id: 'fac-9', latitude: 38.42, longitude: 27.14 });
    renderResults({
      search: queryResult({
        isError: true,
        status: 'error',
        error: new Error('boom'),
        data: [facility],
        refetch,
      }),
      facilities: [facility],
      totalCount: 1,
    });
    expect(screen.getByTestId('municipal-facility-list')).toBeInTheDocument();
    expect(screen.queryByTestId('municipal-facility-error')).not.toBeInTheDocument();
    const notice = screen.getByTestId('municipal-refresh-failed');
    expect(notice).toHaveTextContent(
      "Couldn't refresh municipal parking. Occupancy shown may be out of date.",
    );
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  describe('occupancy in the rows (E2E-WB-29)', () => {
    const observedAt = '2026-12-22T10:00:00Z';
    const observedMs = Date.parse(observedAt);
    const live = (id: string, availableSpaces: number, ageMinutes: number) => {
      const at = new Date(observedMs - ageMinutes * 60_000).toISOString();
      return makeMunicipalFacility({
        id,
        displayName: id,
        availableSpaces,
        capacityTotal: 200,
        freshness: 'LIVE',
        availabilityFreshness: ageMinutes < 5 ? 'LIVE' : ageMinutes < 15 ? 'AGING' : 'STALE',
        lastUpdatedAt: at,
        availabilityObservationTimestamp: at,
      });
    };

    it('tells a free, a full, an ageing, an out-of-date and an unknown car park apart', async () => {
      const facilities = [
        live('Free', 57, 1),
        live('Packed', 0, 1),
        live('Older', 20, 7),
        live('Stale', 30, 40),
        makeMunicipalFacility({ id: 'Static', displayName: 'Static' }),
      ];
      const { container } = renderResults({
        search: queryResult({ isSuccess: true, status: 'success', data: facilities }),
        facilities,
        totalCount: facilities.length,
        freshnessClock: { nowMs: observedMs, receivedAtMs: observedMs },
      });

      const rows = screen.getAllByTestId('municipal-facility-result');
      const expected = [
        '57 open / 200 spaces',
        'Full · Capacity: 200',
        '20 open / 200 spaces · 7m ago',
        'Occupancy out of date',
        'Occupancy unknown',
      ];
      expect(rows.map((row) => within(row).getByTestId('municipal-result-occupancy').textContent)).toEqual(expected);
      rows.forEach((row, index) => expect(row.getAttribute('aria-label')).toContain(`, ${expected[index]}`));
      expect(rows[3]).not.toHaveTextContent('30');
      expect((await axe(container)).violations).toEqual([]);
    });

    it('says that a car park is closed in place of its access, and counts it as closed (DQ-1)', () => {
      const facilities: MunicipalFacility[] = [
        live('Free', 57, 1),
        { ...live('Shut', 0, 1), openState: 'CLOSED', availableSpaces: null, availabilityFreshness: 'UNAVAILABLE' },
      ];
      renderResults({
        search: queryResult({ isSuccess: true, status: 'success', data: facilities }),
        facilities,
        totalCount: facilities.length,
        freshnessClock: { nowMs: observedMs, receivedAtMs: observedMs },
      });

      const [, row] = screen.getAllByTestId('municipal-facility-result');
      expect(row.getAttribute('aria-label')).toMatch(/^Car park: Shut, .*, Closed now$/);
      expect(within(row).getByTestId('municipal-result-occupancy')).toHaveTextContent('Closed now');
      expect(within(row).queryByTestId('municipal-access-restriction')).not.toBeInTheDocument();
      expect(screen.getByTestId('municipal-occupancy-summary')).toHaveTextContent(
        'Facilities: 2 · 1 live occupancy · 0 without live data · 1 closed now',
      );
    });
  });

  it('offers to ask again when the first load fails (E2E-WB-38)', () => {
    const refetch = vi.fn();
    renderResults({
      search: queryResult({ isError: true, status: 'error', error: new Error('boom'), refetch }),
      facilities: [],
      totalCount: 0,
    });
    const error = screen.getByTestId('municipal-facility-error');
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('shows every filter chip instead of scrolling some out of sight (E2E-WE-39)', () => {
    const sourceLabel = 'Izmir Buyuksehir Belediyesi / IZUM';
    renderResults({ availableSourceLabels: [sourceLabel], availableFacilityTypes: ['ON_STREET', 'OFF_STREET'] });
    const filters = screen.getByTestId('municipal-facility-filters');
    // No layout in jsdom: a row that wraps has no hidden end.
    expect(filters).toHaveClass('flex-wrap');
    expect(filters.className).not.toMatch(/overflow-x|hide-scrollbar/);
    const source = within(filters).getByTestId('municipal-filter-source');
    expect(source).toHaveAttribute('title', 'İzmir Büyükşehir Belediyesi / İZUM');
    expect(source.innerHTML).not.toMatch(/max-w-\[/);
  });

  it('counts aged live facilities as out of date in the summary (#669)', () => {
    const observedAt = '2026-11-30T10:00:00Z';
    const osm = makeMunicipalFacility({ id: 'fac-osm' });
    const izum = makeMunicipalFacility({
      id: 'fac-izum',
      contributingSourceKeys: ['izmir-izum-otoparklar'],
      availableSpaces: 5,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      lastUpdatedAt: observedAt,
      availabilityObservationTimestamp: observedAt,
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
    });
    renderResults({
      search: queryResult({ isSuccess: true, status: 'success', data: [osm, izum] }),
      facilities: [osm, izum],
      totalCount: 2,
      freshnessClock: {
        nowMs: Date.parse(observedAt) + 16 * 60_000,
        receivedAtMs: Date.parse(observedAt),
      },
    });
    expect(screen.getByTestId('municipal-occupancy-summary')).toHaveTextContent(
      'Facilities: 2 · 0 live occupancy · 1 without live data · 1 live data out of date',
    );
  });
});
