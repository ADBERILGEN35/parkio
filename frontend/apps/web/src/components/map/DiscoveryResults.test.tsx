import type { PublicSpot } from '@parkio/types';
import type { UseQueryResult } from '@tanstack/react-query';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import {
  EMPTY_FILTERS,
  availableSorts,
  availableStatuses,
  defaultSort,
  filterSpots,
  sortSpots,
  withDistance,
  type SpotFilters,
  type SpotSort,
} from '@/lib/spotDiscovery';
import { DiscoveryResults } from './DiscoveryResults';

const scrollIntoList = vi.hoisted(() => vi.fn());
vi.mock('./scrollIntoList', () => ({ scrollIntoList }));

function makeSpot(overrides: Partial<PublicSpot> & Pick<PublicSpot, 'id'>): PublicSpot {
  return {
    mediaId: 'm',
    latitude: 38.42,
    longitude: 27.14,
    addressText: 'Somewhere',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    expiresAt: '2026-06-20T12:00:00Z',
    createdAt: '2026-06-20T10:00:00Z',
    updatedAt: '2026-06-20T10:00:00Z',
    ...overrides,
  };
}

const center = { lat: 38.42, lng: 27.14 };

// far-old is the *farthest* but the *newest*; near is closest but older + UNCERTAIN
// legal — so nearest vs newest sort, status filter, and legal filter all diverge.
const spots: PublicSpot[] = [
  makeSpot({
    id: 'far',
    addressText: 'Far Street',
    latitude: 38.5,
    longitude: 27.3,
    status: 'FILLED',
    legalStatus: 'LEGAL',
    createdAt: '2026-06-20T11:00:00Z',
  }),
  makeSpot({
    id: 'near',
    addressText: 'Near Avenue',
    latitude: 38.421,
    longitude: 27.141,
    status: 'ACTIVE',
    legalStatus: 'UNCERTAIN',
    createdAt: '2026-06-18T10:00:00Z',
  }),
];

/** Wires DiscoveryResults exactly like MapPage does, to exercise real behavior. */
function Harness() {
  const [filters, setFilters] = useState<SpotFilters>(EMPTY_FILTERS);
  const [sort, setSort] = useState<SpotSort | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const withDist = withDistance(spots, center);
  const statuses = availableStatuses(withDist);
  const sortOptions = availableSorts(true);
  const effectiveSort = sort && sortOptions.includes(sort) ? sort : defaultSort(true);
  const visible = sortSpots(filterSpots(withDist, filters), effectiveSort);

  const search = {
    isPending: false,
    isError: false,
    error: null,
    data: spots,
  } as unknown as UseQueryResult<PublicSpot[], Error>;

  return (
    <div>
      <span data-testid="selected">{selectedId ?? 'none'}</span>
      <DiscoveryResults
        search={search}
        params={{ lat: center.lat, lng: center.lng }}
        spots={visible}
        totalCount={withDist.length}
        filters={filters}
        onFiltersChange={setFilters}
        availableStatuses={statuses}
        sort={effectiveSort}
        onSortChange={setSort}
        sortOptions={sortOptions}
        selectedId={selectedId}
        onSelect={setSelectedId}
        userVehicleType="SEDAN"
      />
    </div>
  );
}

function renderDiscoveryWithSelection(
  selectionFromMap: boolean,
  selectedId: string | null,
) {
  const withDist = withDistance(spots, center);
  const statuses = availableStatuses(withDist);
  const sortOptions = availableSorts(true);
  const effectiveSort = defaultSort(true);
  const search = {
    isPending: false,
    isError: false,
    error: null,
    data: spots,
  } as unknown as UseQueryResult<PublicSpot[], Error>;

  return renderWithProviders(
    <DiscoveryResults
      search={search}
      params={{ lat: center.lat, lng: center.lng }}
      spots={sortSpots(withDist, effectiveSort)}
      totalCount={withDist.length}
      filters={EMPTY_FILTERS}
      onFiltersChange={() => undefined}
      availableStatuses={statuses}
      sort={effectiveSort}
      onSortChange={() => undefined}
      sortOptions={sortOptions}
      selectedId={selectedId}
      onSelect={() => undefined}
      selectionFromMap={selectionFromMap}
      userVehicleType="SEDAN"
    />,
  );
}

function listAddresses() {
  // Each card has an address link first, then a "View details" CTA link.
  return screen.getAllByRole('listitem').map((li) => within(li).getAllByRole('link')[0].textContent);
}

describe('DiscoveryResults', () => {
  it('shows the result count and a distance chip per spot', () => {
    renderWithProviders(<Harness />);
    expect(screen.getByRole('heading', { name: /2 spots/ })).toBeInTheDocument();
    // Distance chips are derived from real coordinates (no fabricated metrics).
    expect(screen.getAllByText(/^\d+(\.\d+)? (m|km)$/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('Fits your vehicle')).toHaveLength(2);
  });

  it('tells the number of spots of each answer in one status, which was there before the answer (AY-5)', async () => {
    function Page() {
      const [data, setData] = useState<PublicSpot[]>();
      const found = withDistance(data ?? [], center);
      return (
        <>
          <button type="button" onClick={() => setData(spots)}>answer</button>
          <button type="button" onClick={() => setData([])}>nothing</button>
          <DiscoveryResults
            search={{ isPending: !data, isError: false, error: null, data } as unknown as UseQueryResult<PublicSpot[], Error>}
            params={{ lat: center.lat, lng: center.lng }}
            spots={found}
            totalCount={found.length}
            filters={EMPTY_FILTERS}
            onFiltersChange={() => undefined}
            availableStatuses={availableStatuses(found)}
            sort="nearest"
            onSortChange={() => undefined}
            sortOptions={availableSorts(true)}
            selectedId={null}
            onSelect={() => undefined}
          />
        </>
      );
    }
    renderWithProviders(<Page />);
    const user = userEvent.setup();
    const waiting = screen.getAllByRole('status');
    const speaking = () => screen.getAllByRole('status').filter((status) => status.textContent);

    await user.click(screen.getByRole('button', { name: 'answer' }));
    expect(speaking().map((status) => status.textContent)).toEqual(['2 spots']);
    expect(waiting).toContain(speaking()[0]);

    await user.click(screen.getByRole('button', { name: 'nothing' }));
    expect(speaking().map((status) => status.textContent)).toEqual(['No spots nearby']);
  });

  it('leads on from a search without spots: search wider, share one (PG-7)', async () => {
    const onSearchWider = vi.fn();
    const empty = (wider?: () => void) => (
      <DiscoveryResults
        search={{ isPending: false, isError: false, error: null, data: [] } as unknown as UseQueryResult<PublicSpot[], Error>}
        params={{ lat: center.lat, lng: center.lng }}
        spots={[]}
        totalCount={0}
        filters={EMPTY_FILTERS}
        onFiltersChange={() => undefined}
        availableStatuses={[]}
        sort="nearest"
        onSortChange={() => undefined}
        sortOptions={availableSorts(true)}
        selectedId={null}
        onSelect={() => undefined}
        onSearchWider={wider}
      />
    );
    const { unmount } = renderWithProviders(empty(onSearchWider));

    expect(screen.getByRole('link', { name: 'Share a spot' })).toHaveAttribute('href', '/upload');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Search wider (5 km)' }));
    expect(onSearchWider).toHaveBeenCalledOnce();

    // Nothing wider to offer: the button goes, the way to share stays.
    unmount();
    renderWithProviders(empty());
    expect(screen.queryByRole('button', { name: /Search wider/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Share a spot' })).toBeInTheDocument();
  });

  it('keeps the filter row from being squeezed by the scrolling column around it', () => {
    renderWithProviders(<Harness />);
    // No layout in jsdom: as a scroll container the row may shrink to nothing unless it opts out.
    expect(screen.getByRole('group', { name: 'Filter results' })).toHaveClass('shrink-0');
  });

  it('shows every filter chip instead of scrolling some out of sight (E2E-WE-39)', () => {
    renderWithProviders(<Harness />);
    const filters = screen.getByRole('group', { name: 'Filter results' });
    expect(filters).toHaveClass('flex-wrap');
    expect(filters.className).not.toMatch(/overflow-x|hide-scrollbar/);
  });

  it('offers to ask again when the first load fails (E2E-WB-38)', async () => {
    const user = userEvent.setup();
    const refetch = vi.fn();
    const search = {
      isPending: false,
      isError: true,
      isFetching: false,
      error: new Error('boom'),
      data: undefined,
      refetch,
    } as unknown as UseQueryResult<PublicSpot[], Error>;
    renderWithProviders(
      <DiscoveryResults
        search={search}
        params={{ lat: center.lat, lng: center.lng }}
        spots={[]}
        totalCount={0}
        filters={EMPTY_FILTERS}
        onFiltersChange={() => undefined}
        availableStatuses={[]}
        sort="nearest"
        onSortChange={() => undefined}
        sortOptions={['nearest']}
        selectedId={null}
        onSelect={() => undefined}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('defaults to nearest sort (closest spot first)', () => {
    renderWithProviders(<Harness />);
    expect(listAddresses()[0]).toBe('Near Avenue');
  });

  it('re-sorts by newest on demand', async () => {
    const user = userEvent.setup();
    renderWithProviders(<Harness />);

    expect(listAddresses()[0]).toBe('Near Avenue'); // nearest default
    await user.selectOptions(screen.getByLabelText('Sort'), 'newest');
    expect(listAddresses()[0]).toBe('Far Street'); // newest createdAt wins
  });

  it('filters the list by status and reflects the narrowed count', async () => {
    const user = userEvent.setup();
    renderWithProviders(<Harness />);

    expect(screen.getAllByRole('listitem')).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Active', pressed: false }));

    expect(screen.getByRole('heading', { name: 'Spots: 1 of 2' })).toBeInTheDocument();
    expect(listAddresses()).toEqual(['Near Avenue']);

    // Clearing restores the full list.
    await user.click(screen.getByRole('button', { name: /Clear/ }));
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('shows the no-match state when filters exclude every spot', async () => {
    const user = userEvent.setup();
    renderWithProviders(<Harness />);

    // ACTIVE spot is UNCERTAIN-legal, so status=Active + legal-only yields nothing.
    await user.click(screen.getByRole('button', { name: 'Active' }));
    await user.click(screen.getByRole('button', { name: /Legal only/ }));

    expect(screen.getByText('No spots match these filters')).toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('selects a spot and preserves the selection across a re-sort', async () => {
    const user = userEvent.setup();
    renderWithProviders(<Harness />);

    await user.click(screen.getByRole('button', { name: /Show Near Avenue on map/ }));
    expect(screen.getByTestId('selected')).toHaveTextContent('near');

    // Selection must survive sort changes.
    await user.selectOptions(screen.getByLabelText('Sort'), 'newest');
    expect(screen.getByTestId('selected')).toHaveTextContent('near');
    expect(screen.getByRole('button', { name: /Show Near Avenue on map/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('scrolls a selected spot into view, inside its list only, for map-origin selection', () => {
    scrollIntoList.mockClear();

    renderDiscoveryWithSelection(true, 'near');

    expect(scrollIntoList).toHaveBeenCalledTimes(1);
    expect(scrollIntoList.mock.calls[0][0]).toBe(
      screen.getByRole('button', { name: /Show Near Avenue on map/ }).closest('li'),
    );
  });

  it('does not scroll the list for list-origin selection', () => {
    scrollIntoList.mockClear();

    renderDiscoveryWithSelection(false, 'near');

    expect(scrollIntoList).not.toHaveBeenCalled();
  });
  it('keeps cached results and says the refresh failed when a refetch fails (#669)', async () => {
    const refetch = vi.fn();
    const withDist = withDistance(spots, center);
    const search = {
      isPending: false,
      isError: true,
      error: new Error('Service unavailable'),
      data: spots,
      refetch,
    } as unknown as UseQueryResult<PublicSpot[], Error>;
    renderWithProviders(
      <DiscoveryResults
        search={search}
        params={{ lat: center.lat, lng: center.lng }}
        spots={sortSpots(withDist, defaultSort(true))}
        totalCount={withDist.length}
        filters={EMPTY_FILTERS}
        onFiltersChange={() => undefined}
        availableStatuses={availableStatuses(withDist)}
        sort={defaultSort(true)}
        onSortChange={() => undefined}
        sortOptions={availableSorts(true)}
        selectedId={null}
        onSelect={() => undefined}
      />,
    );
    expect(screen.getByText('Near Avenue')).toBeInTheDocument();
    const notice = screen.getByTestId('discovery-refresh-failed');
    expect(notice).toHaveTextContent("Couldn't refresh the results. They may be out of date.");
    await userEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('still shows the load error when no results were ever loaded', () => {
    const search = {
      isPending: false,
      isError: true,
      error: new Error('Service unavailable'),
      data: undefined,
      refetch: vi.fn(),
    } as unknown as UseQueryResult<PublicSpot[], Error>;
    renderWithProviders(
      <DiscoveryResults
        search={search}
        params={{ lat: center.lat, lng: center.lng }}
        spots={[]}
        totalCount={0}
        filters={EMPTY_FILTERS}
        onFiltersChange={() => undefined}
        availableStatuses={[]}
        sort={defaultSort(true)}
        onSortChange={() => undefined}
        sortOptions={availableSorts(true)}
        selectedId={null}
        onSelect={() => undefined}
      />,
    );
    expect(screen.queryByTestId('discovery-refresh-failed')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('hands the map search and the distance a card shows to the spot page', async () => {
    const withDist = withDistance(spots, center);
    const search = { isPending: false, isError: false, error: null, data: spots };
    const { router } = renderWithProviders(
      <DiscoveryResults
        search={search as unknown as UseQueryResult<PublicSpot[], Error>}
        params={{ lat: center.lat, lng: center.lng }}
        spots={withDist}
        totalCount={withDist.length}
        filters={EMPTY_FILTERS}
        onFiltersChange={() => undefined}
        availableStatuses={availableStatuses(withDist)}
        sort={defaultSort(true)}
        onSortChange={() => undefined}
        sortOptions={availableSorts(true)}
        selectedId={null}
        onSelect={() => undefined}
      />,
      { initialEntries: ['/map?lat=38.46&lng=27.21&place=Bornova'] },
    );
    const card = screen.getAllByRole('listitem')[0];
    const shown = withDist.find((spot) => within(card).queryByText(spot.addressText ?? ''));

    await userEvent.setup().click(within(card).getByRole('link', { name: 'View details' }));

    expect(router.state.location.state).toEqual({
      mapSearch: '?lat=38.46&lng=27.21&place=Bornova',
      distanceMeters: shown?.distanceMeters,
    });
    expect(shown?.distanceMeters).toBeGreaterThan(0);
  });
});
