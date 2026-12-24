import type {
  MunicipalFacility,
  MunicipalFacilityNearbyParams,
  MunicipalFacilityType,
} from '@parkio/types';
import {
  displaySourceLabelForFilter,
  municipalClosedNow,
  summarizeMunicipalOccupancy,
  type MunicipalFreshnessClock,
} from '@parkio/geo';
import { EmptyState, Icon, SpotCardSkeleton, cn } from '@parkio/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { RefreshFailedNotice } from '@/components/map/RefreshFailedNotice';
import { scrollIntoList } from '@/components/map/scrollIntoList';
import {
  DEFAULT_MUNICIPAL_RADIUS_METERS,
  MUNICIPAL_RADIUS_PRESETS_METERS,
  formatMunicipalRadiusLabel,
  nextMunicipalRadiusMeters,
  previousMunicipalRadiusMeters,
} from '@/lib/municipalDiscoveryRadius';
import {
  EMPTY_MUNICIPAL_FILTERS,
  MUNICIPAL_AVAILABILITY_FILTERS,
  formatDistance,
  hasActiveMunicipalFilters,
  haversineMeters,
  type MunicipalAvailabilityFilter,
  type MunicipalFacilityFilters,
} from '@/lib/spotDiscovery';
import { hasMunicipalSource } from '@/lib/carParkKind';
import { outsideCoveredCities } from '@/lib/coveredCities';
import { awaitsFirstRows } from '@/lib/mapDiscoveryChrome';
import { municipalOccupancyText, type MunicipalOccupancyText } from '@/lib/municipalOccupancyText';
import { municipalSourceTexts, sourceLabelText } from '@/lib/municipalSourceText';
import { trackProductEvent } from '@/services/productAnalytics';

export interface MunicipalFacilityResultsProps {
  search: UseQueryResult<MunicipalFacility[], Error>;
  params: MunicipalFacilityNearbyParams | null;
  /** Active municipal search radius (always sent as radiusMeters). */
  radiusMeters?: number;
  onRadiusMetersChange?: (radiusMeters: number) => void;
  /** Leads from a place without car park data to a city that has it. */
  onShowCoveredCity?: () => void;
  /** Already filtered facilities ready to render. */
  facilities: MunicipalFacility[];
  /** Count before presentation filters (for "x of y"). */
  totalCount: number;
  /**
   * True when the facility nearby API hit its limit (independent of roadside merge).
   * Drives the continuation control that changes {@code radiusMeters}.
   */
  resultsCapped?: boolean;
  /** The limit the roadside rows merged into the list hit; unset while they were not cut. */
  roadsideCappedAt?: number;
  /** Set when roadside rows come from a smaller radius than the facilities (their API maximum). */
  roadsideRadiusMeters?: number;
  filters: MunicipalFacilityFilters;
  onFiltersChange: (filters: MunicipalFacilityFilters) => void;
  /** Exact sourceLabel values present in the unfiltered set. */
  availableSourceLabels: string[];
  /** Facility types present in the unfiltered set. */
  availableFacilityTypes: MunicipalFacilityType[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  selectionFromMap?: boolean;
  /** Page clock and the query's receive time, for aging cached live occupancy (#669). */
  freshnessClock?: MunicipalFreshnessClock;
  /**
   * Show the refresh-failed notice inside the list (#669). The phone map shows its own above
   * the sheet instead, where a collapsed sheet cannot hide it.
   */
  showRefreshFailedNotice?: boolean;
  /** Say the number of results to a screen reader. The phone map leaves that to the grip of its sheet. */
  announceCount?: boolean;
}

function facilityTypeLabelKey(type: MunicipalFacilityType): string {
  switch (type) {
    case 'ON_STREET':
      return 'municipal.facilityType.onStreet';
    case 'OFF_STREET':
      return 'municipal.facilityType.offStreet';
    case 'UNKNOWN':
    default:
      return 'municipal.facilityType.unknown';
  }
}

/**
 * Separate discovery list for municipal facilities (WEB-MUNI-01 / WEB-MUNI-03).
 * Never fused with community {@link DiscoveryResults}.
 */
export function MunicipalFacilityResults({
  search,
  params,
  radiusMeters = DEFAULT_MUNICIPAL_RADIUS_METERS,
  onRadiusMetersChange,
  onShowCoveredCity,
  facilities,
  totalCount,
  resultsCapped = false,
  roadsideCappedAt,
  roadsideRadiusMeters,
  filters,
  onFiltersChange,
  availableSourceLabels,
  availableFacilityTypes,
  selectedId,
  onSelect,
  selectionFromMap = false,
  freshnessClock,
  showRefreshFailedNotice = true,
  announceCount = true,
}: MunicipalFacilityResultsProps) {
  const { t } = useTranslation('map');
  const filtersActive = hasActiveMunicipalFilters(filters);
  // Shown without filters only, when `facilities` is every listed row, merged roadside rows
  // included, so the summary counts what the count line counts.
  const occupancySummary = useMemo(
    () => summarizeMunicipalOccupancy(facilities, freshnessClock),
    [facilities, freshnessClock],
  );
  const closedCount = useMemo(
    () => facilities.filter((facility) => municipalClosedNow(facility, freshnessClock)).length,
    [facilities, freshnessClock],
  );
  // A failed background refetch keeps the cached facilities (TanStack keeps `data`):
  // list them, and say the occupancy could not be refreshed, instead of hiding them.
  const refreshFailed = search.isError && search.data !== undefined;
  const loading = awaitsFirstRows(search, totalCount);
  const hasResults = !loading && (search.isSuccess || refreshFailed);
  const sectionRef = useRef<HTMLElement>(null);
  const activeRadius =
    params?.radiusMeters ?? params?.radius ?? radiusMeters ?? DEFAULT_MUNICIPAL_RADIUS_METERS;
  // Far from the cities with car parks a wider search finds nothing either.
  const expandTo = params && outsideCoveredCities(params) ? null : nextMunicipalRadiusMeters(activeRadius);
  const reduceTo = previousMunicipalRadiusMeters(activeRadius);
  const radiusLabel = formatMunicipalRadiusLabel(activeRadius);
  const selectValue = MUNICIPAL_RADIUS_PRESETS_METERS.includes(
    activeRadius as (typeof MUNICIPAL_RADIUS_PRESETS_METERS)[number],
  )
    ? String(activeRadius)
    : String(DEFAULT_MUNICIPAL_RADIUS_METERS);
  const emptyDescription = [
    t('municipal.emptyDescriptionWithRadius', { radius: radiusLabel }),
    expandTo == null && t('municipal.coverage'),
  ]
    .filter(Boolean)
    .join(' ');
  // Each list is cut at its own limit: the merged total says nothing about either.
  const showCapped = resultsCapped;

  if (params === null) {
    return null;
  }

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label={t('municipal.sectionAria')}
      data-testid="municipal-facility-results"
      className="flex flex-col gap-sm border-b border-outline-variant/30 pb-md focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary"
    >
      {/* One status, there before the answer: a text that comes together with its status is not read out everywhere. */}
      <span className="sr-only" role="status" aria-live="polite">
        {!announceCount || !hasResults
          ? ''
          : totalCount === 0
            ? `${t('municipal.emptyTitle')}. ${emptyDescription}`
            : t('municipal.filterStateAria', { count: facilities.length })}
      </span>
      <div className="flex items-center gap-sm">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-secondary/15 text-secondary">
          <Icon name="garage" className="text-[1.125rem] leading-none" filled />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-title-md text-on-surface">{t('municipal.sectionTitle')}</h2>
          <p className="m-0 text-label-sm text-on-surface-variant">{t('municipal.sectionSubtitle')}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-sm" data-testid="municipal-radius-controls">
        <label
          htmlFor="municipal-radius-select"
          className="text-label-sm font-medium text-on-surface"
        >
          {t('municipal.radiusLabel')}
        </label>
        <select
          id="municipal-radius-select"
          data-testid="municipal-radius-select"
          aria-label={t('municipal.radiusSelectAria')}
          className="rounded-full border border-outline-variant/40 bg-surface-container-lowest px-sm py-xs text-label-sm text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary"
          value={selectValue}
          disabled={!onRadiusMetersChange || search.isPending}
          onChange={(event) => {
            const next = Number(event.target.value);
            onRadiusMetersChange?.(next);
          }}
        >
          {MUNICIPAL_RADIUS_PRESETS_METERS.map((preset) => (
            <option key={preset} value={preset}>
              {formatMunicipalRadiusLabel(preset)}
            </option>
          ))}
        </select>
        <span
          className="text-label-sm text-on-surface-variant"
          data-testid="municipal-radius-active"
        >
          {t('municipal.radiusActive', { radius: radiusLabel })}
        </span>
      </div>

      {loading ? (
        <div
          className="flex flex-col gap-sm"
          role="status"
          aria-label={t('municipal.searchingAria')}
          data-testid="municipal-facility-loading"
        >
          <SpotCardSkeleton />
          <SpotCardSkeleton />
        </div>
      ) : null}

      {search.isError && !refreshFailed ? (
        <div data-testid="municipal-facility-error">
          <FriendlyApiErrorMessage
            error={search.error}
            onRetry={() => search.refetch()}
            retrying={search.isFetching}
          />
        </div>
      ) : null}

      {refreshFailed && showRefreshFailedNotice ? (
        <RefreshFailedNotice
          testId="municipal-refresh-failed"
          message={t('municipal.refreshFailed')}
          retryLabel={t('discovery.refreshRetry')}
          onRetry={() => void search.refetch()}
        />
      ) : null}

      {hasResults && totalCount === 0 ? (
        <div data-testid="municipal-facility-empty">
          <EmptyState
            icon="garage"
            title={t('municipal.emptyTitle')}
            description={emptyDescription}
          />
          {expandTo != null && onRadiusMetersChange ? (
            <div className="mt-sm">
              <button
                type="button"
                data-testid="municipal-radius-expand"
                className="inline-flex items-center gap-xs rounded-full border border-secondary/40 bg-secondary/10 px-md py-xs text-label-sm font-semibold text-secondary hover:bg-secondary/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary"
                onClick={() => {
                  // This button goes while the wider search runs: the focus stays in the list.
                  sectionRef.current?.focus({ preventScroll: true });
                  onRadiusMetersChange(expandTo);
                }}
              >
                <Icon name="zoom_out_map" className="text-[1rem] leading-none" />
                {t('municipal.expandRadius', {
                  radius: formatMunicipalRadiusLabel(expandTo),
                })}
              </button>
            </div>
          ) : null}
          {expandTo == null && onShowCoveredCity ? (
            <div className="mt-sm">
              <button
                type="button"
                className="inline-flex items-center gap-xs rounded-full border border-secondary/40 bg-secondary/10 px-md py-xs text-label-sm font-semibold text-secondary hover:bg-secondary/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary"
                onClick={() => {
                  sectionRef.current?.focus({ preventScroll: true });
                  onShowCoveredCity();
                }}
              >
                <Icon name="travel_explore" className="text-[1rem] leading-none" />
                {t('municipal.showCoveredCity')}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {hasResults && totalCount > 0 ? (
        <>
          <p
            className="m-0 text-label-sm font-semibold text-on-surface"
            data-testid="municipal-facility-count"
          >
            {filtersActive
              ? t('municipal.resultsOf', { visible: facilities.length, total: totalCount })
              : t('municipal.resultsCount', { count: totalCount })}
          </p>
          {!filtersActive && (showCapped || roadsideCappedAt != null) ? (
            <div className="flex flex-col gap-xs">
              {showCapped ? (
                <p
                  className="m-0 text-label-sm text-on-surface-variant"
                  data-testid="municipal-results-capped"
                  role="status"
                >
                  {t('municipal.resultsCapped', { limit: params?.limit ?? 100 })}
                </p>
              ) : null}
              {roadsideCappedAt != null ? (
                <p
                  className="m-0 text-label-sm text-on-surface-variant"
                  data-testid="municipal-roadside-capped"
                  role="status"
                >
                  {t('municipal.roadsideCapped', { limit: roadsideCappedAt })}
                </p>
              ) : null}
              {reduceTo != null && onRadiusMetersChange ? (
                <button
                  type="button"
                  data-testid="municipal-radius-reduce"
                  className="inline-flex items-center gap-xs self-start rounded-full border border-secondary/40 bg-secondary/10 px-md py-xs text-label-sm font-semibold text-secondary hover:bg-secondary/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary"
                  onClick={() => onRadiusMetersChange(reduceTo)}
                >
                  <Icon name="zoom_out_map" className="text-[1rem] leading-none" />
                  {t('municipal.reduceRadius', {
                    radius: formatMunicipalRadiusLabel(reduceTo),
                  })}
                </button>
              ) : null}
            </div>
          ) : null}
          {roadsideRadiusMeters != null ? (
            <p
              className="m-0 text-label-sm text-on-surface-variant"
              data-testid="municipal-roadside-radius"
            >
              {t('municipal.roadsideRadius', {
                radius: formatMunicipalRadiusLabel(roadsideRadiusMeters),
              })}
            </p>
          ) : null}
          {!filtersActive && occupancySummary.total > 0 ? (
            <p
              className="m-0 text-label-sm text-on-surface-variant"
              data-testid="municipal-occupancy-summary"
            >
              {occupancySummary.staleLive > 0
                ? t('municipal.summaryBreakdownWithStale', {
                    total: occupancySummary.total,
                    live: occupancySummary.live + occupancySummary.aging,
                    staticOnly: occupancySummary.staticOnly - closedCount,
                    staleLive: occupancySummary.staleLive,
                  })
                : t('municipal.summaryBreakdown', {
                    total: occupancySummary.total,
                    live: occupancySummary.live + occupancySummary.aging,
                    staticOnly: occupancySummary.staticOnly - closedCount,
                  })}
              {closedCount > 0 ? ` · ${t('municipal.summaryClosed', { closed: closedCount })}` : null}
            </p>
          ) : null}

          <MunicipalFilterBar
            filters={filters}
            onFiltersChange={onFiltersChange}
            availableSourceLabels={availableSourceLabels}
            availableFacilityTypes={availableFacilityTypes}
          />

          {facilities.length === 0 ? (
            <div data-testid="municipal-facility-filtered-empty">
              <EmptyState
                icon="filter_alt_off"
                title={t('municipal.filteredEmptyTitle')}
                description={t('municipal.filteredEmptyDescription')}
              />
            </div>
          ) : (
            <ul
              className="m-0 flex list-none flex-col gap-sm p-0"
              data-testid="municipal-facility-list"
            >
              {facilities.map((facility) => (
                <MunicipalFacilityListItem
                  key={facility.id}
                  facility={facility}
                  params={params}
                  selected={facility.id === selectedId}
                  selectionFromMap={selectionFromMap}
                  freshnessClock={freshnessClock}
                  onSelect={() => onSelect(facility.id === selectedId ? null : facility.id)}
                />
              ))}
            </ul>
          )}
        </>
      ) : null}
    </section>
  );
}

function occupancyTextClass({ kind, closed, full }: MunicipalOccupancyText): string {
  if (closed) return 'font-semibold text-error';
  if (kind === 'aging') return 'font-semibold text-tertiary';
  if (kind === 'live') return full ? 'font-semibold text-error' : 'font-semibold text-secondary';
  return '';
}

function MunicipalFacilityListItem({
  facility,
  params,
  selected,
  selectionFromMap,
  freshnessClock,
  onSelect,
}: {
  facility: MunicipalFacility;
  params: MunicipalFacilityNearbyParams;
  selected: boolean;
  selectionFromMap: boolean;
  freshnessClock: MunicipalFreshnessClock | undefined;
  onSelect: () => void;
}) {
  const { t } = useTranslation('map');
  const occupancy = municipalOccupancyText(facility, freshnessClock, t);
  const ref = useRef<HTMLLIElement>(null);
  const municipal = hasMunicipalSource(facility);
  const title =
    facility.displayName?.trim() ||
    facility.addressText?.trim() ||
    t(municipal ? 'municipal.unnamedFacility' : 'assistant.titleFallback.offStreet');
  const distance = useMemo(
    () =>
      haversineMeters(
        { lat: params.lat, lng: params.lng },
        { lat: facility.latitude, lng: facility.longitude },
      ),
    [facility.latitude, facility.longitude, params.lat, params.lng],
  );
  const source = municipalSourceTexts(facility, t).join(' · ');
  const access =
    facility.accessClassification && !occupancy.closed
      ? t(`municipal.access.${facility.accessClassification}`)
      : null;

  useEffect(() => {
    if (selected && selectionFromMap) scrollIntoList(ref.current);
  }, [selected, selectionFromMap]);

  return (
    <li ref={ref}>
      <button
        type="button"
        data-testid="municipal-facility-result"
        aria-label={[
          t('municipal.resultAria', {
            name: title,
            inventory: t(municipal ? 'municipal.inventoryLabel' : 'assistant.titleFallback.offStreet'),
            distance: formatDistance(distance),
            occupancy: occupancy.text,
          }),
          access,
        ]
          .filter(Boolean)
          .join(', ')}
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          'flex w-full items-start gap-sm rounded-2xl border border-transparent bg-surface-container/60 px-md py-sm text-left transition-colors hover:bg-surface-container-high focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary',
          selected && 'border-secondary/40 bg-secondary/10 ring-1 ring-secondary/20',
        )}
      >
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-on-secondary">
          <Icon name="local_parking" className="text-[1.125rem] leading-none" filled />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-label-md font-semibold text-on-surface tight:whitespace-normal">{title}</span>
          <span className="mt-xs flex flex-wrap items-center gap-xs text-label-sm text-on-surface-variant">
            <span className="font-semibold text-on-surface">{formatDistance(distance)}</span>
            <span>
              ·{' '}
              <span
                data-testid="municipal-result-occupancy"
                data-occupancy={occupancy.kind}
                className={occupancyTextClass(occupancy)}
              >
                {occupancy.text}
              </span>
            </span>
          </span>
          {source || access ? (
            <span className="mt-xs block text-label-sm text-on-surface-variant">
              {source ? <span title={source}>{source}</span> : null}
              {source && access ? ' · ' : null}
              {access ? (
                <span data-testid="municipal-access-restriction" title={access}>
                  {access}
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

function MunicipalFilterBar({
  filters,
  onFiltersChange,
  availableSourceLabels,
  availableFacilityTypes,
}: {
  filters: MunicipalFacilityFilters;
  onFiltersChange: (filters: MunicipalFacilityFilters) => void;
  availableSourceLabels: string[];
  availableFacilityTypes: MunicipalFacilityType[];
}) {
  const { t } = useTranslation('map');
  const active = hasActiveMunicipalFilters(filters);

  const setAvailability = (availability: MunicipalAvailabilityFilter) => {
    trackProductEvent('filter_applied', { filterKind: 'availability' });
    onFiltersChange({ ...filters, availability });
  };

  const toggleSource = (label: string) => {
    trackProductEvent('filter_applied', { filterKind: 'source' });
    const next = filters.sourceLabels.includes(label)
      ? filters.sourceLabels.filter((value) => value !== label)
      : [...filters.sourceLabels, label];
    onFiltersChange({ ...filters, sourceLabels: next });
  };

  const toggleType = (type: MunicipalFacilityType) => {
    trackProductEvent('filter_applied', { filterKind: 'type' });
    const next = filters.facilityTypes.includes(type)
      ? filters.facilityTypes.filter((value) => value !== type)
      : [...filters.facilityTypes, type];
    onFiltersChange({ ...filters, facilityTypes: next });
  };

  return (
    <div
      role="group"
      aria-label={t('municipal.filterResultsAria')}
      data-testid="municipal-facility-filters"
      className="flex flex-wrap items-center gap-xs pb-xs"
    >
      {MUNICIPAL_AVAILABILITY_FILTERS.filter((value) => value !== 'all').map((value) => {
        const pressed = filters.availability === value;
        return (
          <FilterChip
            key={value}
            pressed={pressed}
            onClick={() => setAvailability(pressed ? 'all' : value)}
            testId={`municipal-filter-availability-${value}`}
          >
            {t(`municipal.availabilityFilter.${value}`)}
          </FilterChip>
        );
      })}

      {availableSourceLabels.map((label) => {
        const pressed = filters.sourceLabels.includes(label);
        const canonical = displaySourceLabelForFilter(label);
        if (!canonical) return null;
        const displayLabel = sourceLabelText(canonical, t);
        return (
          <FilterChip
            key={label}
            pressed={pressed}
            onClick={() => toggleSource(label)}
            testId="municipal-filter-source"
            title={displayLabel}
          >
            <span className="min-w-0 truncate tight:whitespace-normal">{displayLabel}</span>
          </FilterChip>
        );
      })}

      {availableFacilityTypes.map((type) => {
        const pressed = filters.facilityTypes.includes(type);
        return (
          <FilterChip
            key={type}
            pressed={pressed}
            onClick={() => toggleType(type)}
            testId={`municipal-filter-type-${type}`}
          >
            {t(facilityTypeLabelKey(type))}
          </FilterChip>
        );
      })}

      <FilterChip
        pressed={filters.provenanceOnly}
        onClick={() => {
          trackProductEvent('filter_applied', { filterKind: 'other' });
          onFiltersChange({ ...filters, provenanceOnly: !filters.provenanceOnly });
        }}
        testId="municipal-filter-provenance"
      >
        <Icon name="info" className="text-[0.875rem] leading-none" />
        {t('municipal.provenanceOnly')}
      </FilterChip>

      {active ? (
        <button
          type="button"
          data-testid="municipal-filter-clear"
          onClick={() => {
            trackProductEvent('filter_applied', { filterKind: 'reset' });
            onFiltersChange(EMPTY_MUNICIPAL_FILTERS);
          }}
          className="ml-auto inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full px-sm py-xs text-label-sm font-semibold text-secondary hover:bg-secondary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary"
        >
          <Icon name="close" className="text-[0.875rem] leading-none" />
          {t('municipal.clearFilters')}
        </button>
      ) : null}
    </div>
  );
}

function FilterChip({
  pressed,
  onClick,
  children,
  testId,
  title,
}: {
  pressed: boolean;
  onClick: () => void;
  children: React.ReactNode;
  testId?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      title={title}
      data-testid={testId}
      onClick={onClick}
      className={cn(
        'inline-flex max-w-full shrink-0 items-center gap-xs whitespace-nowrap rounded-full border px-sm py-xs text-label-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary',
        pressed
          ? 'border-secondary bg-secondary/10 text-secondary'
          : 'border-outline-variant/40 bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container',
      )}
    >
      {children}
    </button>
  );
}
