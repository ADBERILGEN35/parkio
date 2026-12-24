import type { NearbySearchParams, ParkingStatus, PublicSpot, VehicleType } from '@parkio/types';
import { EmptyState, Icon, SpotCardSkeleton, cn, getSpotStatusVisual } from '@parkio/ui';
import { spotStatusLabel } from '@/lib/localized-status';
import { awaitsFirstRows } from '@/lib/mapDiscoveryChrome';
import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { SpotResultCard } from '@/components/product/SpotResultCard';
import { RefreshFailedNotice } from './RefreshFailedNotice';
import { scrollIntoList } from './scrollIntoList';
import { formatMunicipalRadiusLabel } from '@/lib/municipalDiscoveryRadius';
import {
  hasActiveFilters,
  type SpotFilters,
  type SpotSort,
  type SpotWithDistance,
} from '@/lib/spotDiscovery';

const ACTION_CLASS =
  'inline-flex items-center gap-xs rounded-full border border-primary/40 bg-primary/10 px-md py-xs text-label-sm font-semibold text-primary no-underline hover:bg-primary/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary';

export interface DiscoveryResultsProps {
  search: UseQueryResult<PublicSpot[], Error>;
  params: NearbySearchParams | null;
  /** Already filtered + sorted spots, ready to render. */
  spots: SpotWithDistance[];
  /** Result count before presentation filters (for the "x of y" label). */
  totalCount: number;
  filters: SpotFilters;
  onFiltersChange: (filters: SpotFilters) => void;
  /** Statuses present in the unfiltered result set, in canonical order. */
  availableStatuses: ParkingStatus[];
  sort: SpotSort;
  onSortChange: (sort: SpotSort) => void;
  sortOptions: SpotSort[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  selectionFromMap?: boolean;
  userVehicleType?: VehicleType | null;
  /**
   * When true, community fetched-empty copy is subordinate to a healthy sibling
   * inventory (WEB-MUNI-06). Hidden inventories must not set this.
   */
  siblingInventoryHasResults?: boolean;
  /** Ticking clock for the cards' countdowns (#669); omitted → time of render. */
  nowMs?: number;
  /**
   * Show the refresh-failed notice inside the list (#669). The phone map shows its own above
   * the sheet instead, where a collapsed sheet cannot hide it.
   */
  showRefreshFailedNotice?: boolean;
  /** Say the number of results to a screen reader. The phone map leaves that to the grip of its sheet. */
  announceCount?: boolean;
  /** Searches {@link WIDER_SEARCH_METERS} around the same place; left out where the search is that wide already. */
  onSearchWider?: () => void;
}

/** As far as a search without results is widened at one press. */
export const WIDER_SEARCH_METERS = 5_000;

/**
 * Discovery panel: result count, sort control, presentation filter chips, and
 * the spot result list. Reused identically by the desktop sidebar and the mobile
 * bottom sheet so behavior stays in one place.
 */
export function DiscoveryResults({
  search,
  params,
  spots,
  totalCount,
  filters,
  onFiltersChange,
  availableStatuses,
  sort,
  onSortChange,
  sortOptions,
  selectedId,
  onSelect,
  selectionFromMap = false,
  userVehicleType = null,
  siblingInventoryHasResults = false,
  nowMs,
  showRefreshFailedNotice = true,
  announceCount = true,
  onSearchWider,
}: DiscoveryResultsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const { t } = useTranslation('map');
  // Read here once for every card: the spot page links back to this map search.
  const { search: mapSearch } = useLocation();
  // A failed background refetch keeps the last results (TanStack keeps `data`): show them,
  // and say they could not be refreshed, instead of replacing them with the error.
  const refreshFailed = search.isError && search.data !== undefined;
  const refreshFailedNotice = refreshFailed && showRefreshFailedNotice ? (
    <RefreshFailedNotice
      testId="discovery-refresh-failed"
      message={t('discovery.refreshFailed')}
      retryLabel={t('discovery.refreshRetry')}
      onRetry={() => void search.refetch()}
    />
  ) : null;

  if (params === null) {
    return (
      <EmptyState
        icon="travel_explore"
        title={t('discovery.idleTitle')}
        description={t('discovery.idleDescription')}
      />
    );
  }

  const filtersActive = hasActiveFilters(filters);
  const emptyTitle = t(
    siblingInventoryHasResults ? 'discovery.emptyWithMunicipalTitle' : 'discovery.emptyTitle',
  );
  const countText = filtersActive
    ? t('discovery.resultsOf', { visible: spots.length, total: totalCount })
    : t('discovery.resultsCount', { count: totalCount });
  /** Every state of the list stands below one status, so the status is there before its text comes into it. */
  const withStatus = (status: string, content: ReactNode) => (
    <div
      ref={listRef}
      tabIndex={-1}
      className="flex flex-col gap-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <span role="status" className="sr-only">
        {announceCount ? status : ''}
      </span>
      {content}
    </div>
  );

  if (awaitsFirstRows(search, totalCount)) {
    return withStatus(
      '',
      <>
        <div>
          <h2 className="m-0 text-title-lg text-on-surface">{t('discovery.searchingTitle')}</h2>
          <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
            {t('discovery.searchingDescription')}
          </p>
        </div>
        <div className="flex flex-col gap-sm" role="status" aria-label={t('discovery.searchingAria')}>
          <SpotCardSkeleton />
          <SpotCardSkeleton />
          <SpotCardSkeleton />
        </div>
      </>,
    );
  }

  if (search.isError && !refreshFailed) {
    return withStatus(
      '',
      <FriendlyApiErrorMessage
        error={search.error}
        onRetry={() => search.refetch()}
        retrying={search.isFetching}
      />,
    );
  }

  if (totalCount === 0) {
    return withStatus(
      emptyTitle,
      <>
        {refreshFailedNotice}
        <EmptyState
          icon="location_off"
          title={emptyTitle}
          description={t(
            siblingInventoryHasResults
              ? 'discovery.emptyWithMunicipalDescription'
              : 'discovery.emptyDescription',
          )}
          action={
            <div className="flex flex-wrap justify-center gap-sm">
              {onSearchWider ? (
                <button
                  type="button"
                  className={ACTION_CLASS}
                  onClick={() => {
                    // This button goes while the wider search runs: the focus stays in the list.
                    listRef.current?.focus({ preventScroll: true });
                    onSearchWider();
                  }}
                >
                  <Icon name="zoom_out_map" className="text-[1rem] leading-none" />
                  {t('discovery.searchWider', { radius: formatMunicipalRadiusLabel(WIDER_SEARCH_METERS) })}
                </button>
              ) : null}
              <Link to="/upload" className={ACTION_CLASS}>
                <Icon name="add_location_alt" className="text-[1rem] leading-none" />
                {t('discovery.shareSpot')}
              </Link>
            </div>
          }
        />
      </>,
    );
  }

  return withStatus(
    countText,
    <>
      <div className="flex items-center justify-between gap-sm">
        <h2 className="m-0 text-title-lg text-on-surface">{countText}</h2>
        <SortControl sort={sort} onSortChange={onSortChange} options={sortOptions} />
      </div>

      {refreshFailedNotice}

      <FilterBar
        filters={filters}
        onFiltersChange={onFiltersChange}
        availableStatuses={availableStatuses}
      />

      {spots.length === 0 ? (
        <EmptyState
          icon="filter_alt_off"
          title={t('discovery.noMatchTitle')}
          description={t('discovery.noMatchDescription')}
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-sm p-0">
          {spots.map((spot) => (
            <SpotListItem
              key={spot.id}
              spot={spot}
              userVehicleType={userVehicleType}
              selected={spot.id === selectedId}
              selectionFromMap={selectionFromMap}
              onSelect={() => onSelect(spot.id)}
              nowMs={nowMs}
              mapSearch={mapSearch}
            />
          ))}
        </ul>
      )}
    </>,
  );
}

function SpotListItem({
  spot,
  userVehicleType,
  selected,
  selectionFromMap,
  onSelect,
  nowMs,
  mapSearch,
}: {
  spot: SpotWithDistance;
  userVehicleType: VehicleType | null;
  selected: boolean;
  selectionFromMap: boolean;
  onSelect: () => void;
  nowMs: number | undefined;
  mapSearch: string;
}) {
  const ref = useRef<HTMLLIElement>(null);

  // Keep the selected card in view when selection is driven from the map marker.
  useEffect(() => {
    if (selected && selectionFromMap) scrollIntoList(ref.current);
  }, [selected, selectionFromMap]);

  return (
    <li ref={ref}>
      <SpotResultCard
        spot={spot}
        userVehicleType={userVehicleType}
        distanceMeters={spot.distanceMeters}
        selected={selected}
        onSelect={onSelect}
        nowMs={nowMs}
        mapSearch={mapSearch}
      />
    </li>
  );
}

function SortControl({
  sort,
  onSortChange,
  options,
}: {
  sort: SpotSort;
  onSortChange: (sort: SpotSort) => void;
  options: SpotSort[];
}) {
  const { t } = useTranslation('map');
  const labels: Record<SpotSort, string> = {
    nearest: t('discovery.sortNearest'),
    newest: t('discovery.sortNewest'),
    recent: t('discovery.sortRecent'),
  };
  return (
    <label className="flex shrink-0 items-center gap-xs tight:min-w-0 tight:shrink text-label-sm text-on-surface-variant">
      <Icon name="sort" className="text-[1rem] leading-none" />
      <span className="sr-only">{t('discovery.sortLabel')}</span>
      <select
        aria-label={t('discovery.sortLabel')}
        value={sort}
        onChange={(event) => onSortChange(event.target.value as SpotSort)}
        className="min-w-0 rounded-full border border-outline-variant/40 bg-surface-container-lowest px-sm py-xs text-label-sm font-medium text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {labels[option]}
          </option>
        ))}
      </select>
    </label>
  );
}

function FilterBar({
  filters,
  onFiltersChange,
  availableStatuses,
}: {
  filters: SpotFilters;
  onFiltersChange: (filters: SpotFilters) => void;
  availableStatuses: ParkingStatus[];
}) {
  const { t } = useTranslation('map');

  const toggleStatus = (status: ParkingStatus) => {
    const next = filters.statuses.includes(status)
      ? filters.statuses.filter((value) => value !== status)
      : [...filters.statuses, status];
    onFiltersChange({ ...filters, statuses: next });
  };

  const active = hasActiveFilters(filters);

  return (
    <div
      role="group"
      aria-label={t('discovery.filterResultsAria')}
      className="flex shrink-0 flex-wrap items-center gap-xs pb-xs"
    >
      {availableStatuses.map((status) => {
        const visual = getSpotStatusVisual(status);
        const on = filters.statuses.includes(status);
        return (
          <FilterChip key={status} pressed={on} onClick={() => toggleStatus(status)}>
            <span className={cn('h-2 w-2 shrink-0 rounded-full', visual.dotClassName)} aria-hidden />
            {spotStatusLabel(status, t)}
          </FilterChip>
        );
      })}

      <FilterChip
        pressed={filters.legalOnly}
        onClick={() => onFiltersChange({ ...filters, legalOnly: !filters.legalOnly })}
      >
        <Icon name="gavel" className="text-[0.875rem] leading-none" />
        {t('discovery.legalOnly')}
      </FilterChip>

      {active ? (
        <button
          type="button"
          onClick={() => onFiltersChange({ statuses: [], legalOnly: false })}
          className="ml-auto inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full px-sm py-xs text-label-sm font-semibold text-primary hover:bg-primary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Icon name="close" className="text-[0.875rem] leading-none" />
          {t('discovery.clear')}
        </button>
      ) : null}
    </div>
  );
}

function FilterChip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'inline-flex shrink-0 items-center gap-xs whitespace-nowrap rounded-full border px-sm py-xs text-label-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        pressed
          ? 'border-primary bg-primary/10 text-primary'
          : 'border-outline-variant/40 bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container',
      )}
    >
      {children}
    </button>
  );
}
