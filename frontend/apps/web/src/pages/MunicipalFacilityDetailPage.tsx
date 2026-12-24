import { isParkioApiError } from '@parkio/api-client';
import { SUPPORT_CONTACT_EMAIL, type MunicipalFacility, type MunicipalFacilityType } from '@parkio/types';
import {
  municipalClosedNow,
  municipalOccupancyPresentationKind,
  type MunicipalFreshnessClock,
  type MunicipalOccupancyPresentationKind,
} from '@parkio/geo';
import { EmptyState, Icon, SoftBadge, Surface, cn } from '@parkio/ui';
import { useMemo, type ReactNode } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { DataSourceCredits } from '@/components/map/DataSourceCredits';
import { RefreshFailedNotice } from '@/components/map/RefreshFailedNotice';
import { frontendConfig } from '@/config/env';
import { useAuthStore } from '@/auth/store';
import { useActiveParkingSessionQuery } from '@/data/hooks/useParkingSessionQueries';
import { useMunicipalFacilityDetailQuery } from '@/data/hooks/useParkingQueries';
import { ParkHereAtFacilityButton } from '@/features/parked-car';
import { FavouriteParkingToggle } from '@/features/smart-parking-assistant/FavouriteParkingToggle';
import { hasMunicipalSource } from '@/lib/carParkKind';
import { formatNumber } from '@/lib/format';
import { readMapLinkState } from '@/lib/mapSearchUrlState';
import { accessIcon } from '@/lib/municipalAccess';
import { municipalOccupancyAgeLabel } from '@/lib/municipalOccupancyAge';
import {
  municipalAvailabilityText,
  municipalClosedText,
  municipalListText,
  municipalStatusText,
} from '@/lib/municipalOccupancyText';
import { municipalSourceTexts } from '@/lib/municipalSourceText';
import { municipalFeeText, municipalHoursText } from '@/lib/municipalTermsText';
import { formatDistance } from '@/lib/spotDiscovery';
import { useDiscoveryClock } from '@/lib/useDiscoveryClock';
import { isValidRouteParameter } from '@/routing/route-manifest';
import { trackProductEvent } from '@/services/productAnalytics';
import { MunicipalFacilityLocationSection } from './MunicipalFacilityLocationSection';

/** Only for one along a street: for any other the badge above its name already says what it is. */
function facilityTypeLabelKey(type: MunicipalFacilityType): string | null {
  return type === 'ON_STREET' ? 'municipal.facilityType.onStreet' : null;
}

function FacilityDetailSkeleton() {
  return (
    <div
      className="flex flex-col gap-md"
      role="status"
      aria-busy="true"
      data-testid="municipal-facility-detail-loading"
    >
      <div className="h-8 w-2/3 animate-pulse rounded-xl bg-surface-container" />
      <div className="h-40 animate-pulse rounded-3xl bg-surface-container" />
      <div className="h-24 animate-pulse rounded-3xl bg-surface-container" />
    </div>
  );
}

function DetailSection({
  title,
  testId,
  headingId,
  children,
}: {
  title: string;
  testId: string;
  headingId: string;
  children: ReactNode;
}) {
  return (
    <Surface level="raised" className="rounded-3xl p-md md:p-lg" data-testid={testId}>
      <h2 id={headingId} className="m-0 mb-md text-title-md text-on-surface">
        {title}
      </h2>
      {children}
    </Surface>
  );
}

function OccupancyMetric({
  value,
  label,
  testId,
}: {
  value: number;
  label: string;
  testId: string;
}) {
  return (
    <div
      className="flex min-w-0 flex-col gap-xs rounded-2xl bg-surface-container/70 px-md py-sm"
      data-testid={testId}
    >
      <span className="text-headline-sm font-semibold tabular-nums text-on-surface">{formatNumber(value)}</span>
      <span className="text-label-sm text-on-surface-variant">{label}</span>
    </div>
  );
}

function FacilityOccupancySection({
  facility,
  occupancyKind,
  freshnessClock,
}: {
  facility: MunicipalFacility;
  occupancyKind: MunicipalOccupancyPresentationKind;
  freshnessClock: MunicipalFreshnessClock;
}) {
  const { t } = useTranslation('map');
  const isLive = occupancyKind === 'live' || occupancyKind === 'aging';
  const occupancyAge = municipalOccupancyAgeLabel(facility, occupancyKind, freshnessClock);
  const closed = municipalClosedNow(facility, freshnessClock);
  const availability = municipalAvailabilityText(facility, freshnessClock, t);

  return (
    <DetailSection
      title={t('municipal.detail.occupancyTitle')}
      testId="municipal-facility-occupancy"
      headingId="municipal-facility-occupancy-heading"
    >
      <div className="flex flex-col gap-md">
        {/* Closed now: neither how fresh the count is nor who may park there says anything then. */}
        {closed ? (
          <SoftBadge tone="danger" icon="block" className="w-fit" data-testid="municipal-closed">
            {municipalClosedText(facility, t)}
          </SoftBadge>
        ) : (
          <SoftBadge
            tone={isLive ? 'success' : occupancyKind === 'stale_live' ? 'warning' : 'neutral'}
            icon={isLive ? 'sensors' : 'info'}
            className="w-fit"
            data-testid="municipal-occupancy-status"
          >
            {municipalStatusText(facility, freshnessClock, t)}
          </SoftBadge>
        )}

        {isLive && facility.availableSpaces === 0 ? (
          <SoftBadge
            tone={occupancyKind === 'live' ? 'danger' : 'warning'}
            className="w-fit"
            data-testid="municipal-full"
          >
            {t('municipal.full')}
          </SoftBadge>
        ) : null}

        {facility.accessClassification && !closed ? (
          <SoftBadge
            tone={
              facility.accessClassification === 'PUBLIC' || facility.accessClassification === 'PERMISSIVE'
                ? 'success'
                : facility.accessClassification === 'UNKNOWN'
                  ? 'neutral'
                  : 'warning'
            }
            icon={accessIcon(facility.accessClassification)}
            className="w-fit"
            data-testid="municipal-access-restriction"
          >
            {t(`municipal.access.${facility.accessClassification}`)}
          </SoftBadge>
        ) : null}

        {isLive && facility.availableSpaces != null ? (
          <div
            className="grid grid-cols-1 gap-sm sm:grid-cols-3"
            data-testid="municipal-availability-copy"
            role="group"
            aria-label={t('municipal.detail.occupancyMetricsAria')}
          >
            <OccupancyMetric
              value={facility.availableSpaces}
              label={t('municipal.detail.spacesOpen')}
              testId="municipal-occupancy-available"
            />
            {facility.occupiedSpaces != null ? (
              <OccupancyMetric
                value={facility.occupiedSpaces}
                label={t('municipal.detail.spacesOccupied')}
                testId="municipal-occupancy-occupied"
              />
            ) : null}
            {facility.capacityTotal != null ? (
              <OccupancyMetric
                value={facility.capacityTotal}
                label={t('municipal.detail.spacesCapacity')}
                testId="municipal-occupancy-capacity"
              />
            ) : null}
          </div>
        ) : availability ? (
          <p
            className="m-0 text-body-md text-on-surface"
            data-testid="municipal-availability-copy"
          >
            {availability}
          </p>
        ) : null}

        {occupancyAge ? (
          <p
            className="m-0 text-label-sm text-on-surface-variant"
            data-testid="municipal-occupancy-updated"
          >
            {t('municipal.detail.updatedAgo', { time: occupancyAge })}
          </p>
        ) : null}
      </div>
    </DetailSection>
  );
}

function FacilityInfoSection({ facility, closed }: { facility: MunicipalFacility; closed: boolean }) {
  const { t } = useTranslation('map');
  const hours = municipalHoursText(facility, closed, t);
  const fee = municipalFeeText(facility, t);
  const rows = [
    ['operator', t('municipal.operator'), facility.operatorName?.trim()],
    ['hours', t('municipal.hours.label'), hours],
    ['fee', t('municipal.fee.label'), fee],
  ].filter(([, , says]) => says);
  if (rows.length === 0) {
    return null;
  }
  // Hours from a list are as old as the list.
  const list = hours || fee ? municipalListText(facility, t) : null;

  return (
    <DetailSection
      title={t('municipal.detail.facilityInfoTitle')}
      testId="municipal-facility-info"
      headingId="municipal-facility-info-heading"
    >
      <dl className="m-0 flex flex-col gap-sm">
        {rows.map(([row, label, says]) => (
          <div key={row} className="flex flex-col gap-xs sm:flex-row sm:gap-md">
            <dt className="m-0 shrink-0 text-label-sm font-medium text-on-surface-variant sm:w-40">{label}</dt>
            <dd
              className="m-0 min-w-0 text-body-md text-on-surface"
              data-testid={`municipal-facility-${row}`}
            >
              {says}
            </dd>
          </div>
        ))}
      </dl>
      {list ? <p className="m-0 mt-sm text-label-sm text-on-surface-variant">{list}</p> : null}
    </DetailSection>
  );
}

function FacilitySourceSection({ facility }: { facility: MunicipalFacility }) {
  const { t } = useTranslation('map');
  const dataSources = municipalSourceTexts(facility, t);
  if (dataSources.length === 0) {
    return null;
  }
  const headingKey = dataSources.length > 1 ? 'municipal.dataSources' : 'municipal.dataSource';

  return (
    <DetailSection
      title={t(headingKey)}
      testId="municipal-facility-source"
      headingId="municipal-facility-source-heading"
    >
      <ul className="m-0 list-none space-y-xs p-0" data-testid="municipal-facility-source-list">
        {dataSources.map((label) => (
          <li key={label} className="text-body-md text-on-surface">
            {label}
          </li>
        ))}
      </ul>
      <DataSourceCredits />
    </DetailSection>
  );
}

function FacilityDetailBody({
  facility,
  distanceMeters,
  receivedAtMs,
}: {
  facility: MunicipalFacility;
  distanceMeters: number | null;
  /** Device time the detail response arrived (TanStack's `dataUpdatedAt`). */
  receivedAtMs: number;
}) {
  const { t } = useTranslation('map');
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const activeSessionQuery = useActiveParkingSessionQuery({ enabled: isAuthenticated });
  const hasActive =
    isAuthenticated && activeSessionQuery.data?.status === 'ACTIVE';
  const municipal = hasMunicipalSource(facility);
  const title =
    facility.displayName?.trim() ||
    facility.addressText?.trim() ||
    t(municipal ? 'municipal.unnamedFacility' : 'assistant.titleFallback.offStreet');
  // The page owns the clock: a detail left open stops calling aged occupancy live (#669).
  const nowMs = useDiscoveryClock();
  const freshnessClock = useMemo(() => ({ nowMs, receivedAtMs }), [nowMs, receivedAtMs]);
  const occupancyKind = municipalOccupancyPresentationKind(facility, freshnessClock);
  const typeKey = facilityTypeLabelKey(facility.facilityType);

  return (
    <article
      data-testid="municipal-facility-detail"
      aria-labelledby="municipal-facility-detail-title"
      className="flex flex-col gap-lg"
    >
      <header className="flex flex-col gap-sm" data-testid="municipal-facility-header">
        <SoftBadge tone="success" icon="garage" className="w-fit" data-testid="facility-kind">
          {t(municipal ? 'municipal.inventoryLabel' : 'assistant.titleFallback.offStreet')}
        </SoftBadge>
        <h1
          id="municipal-facility-detail-title"
          className="m-0 text-headline-md text-on-surface md:text-headline-lg"
        >
          {title}
        </h1>
        {distanceMeters != null || typeKey ? (
          <div className="flex flex-wrap items-center gap-x-sm gap-y-xs text-label-sm text-on-surface-variant">
            {distanceMeters != null ? (
              <span
                className="inline-flex items-center gap-xs rounded-full bg-secondary/10 px-sm py-xs font-semibold text-secondary"
                data-testid="municipal-facility-distance"
              >
                <Icon name="near_me" className="text-[0.875rem] leading-none" />
                <span className="sr-only">{t('municipal.detail.distanceLabel')}: </span>
                {formatDistance(distanceMeters)}
              </span>
            ) : null}
            {typeKey ? (
              <span
                className="inline-flex items-center gap-xs rounded-full bg-surface-container px-sm py-xs"
                data-testid="municipal-facility-type"
              >
                <span className="sr-only">{t('municipal.facilityTypeLabel')}: </span>
                {t(typeKey)}
              </span>
            ) : null}
          </div>
        ) : null}
        {isAuthenticated && !hasActive ? (
          <ParkHereAtFacilityButton
            facilityId={facility.id}
            latitude={facility.latitude}
            longitude={facility.longitude}
            displayLabel={title}
            originSurface="municipal_detail"
          />
        ) : null}
        {isAuthenticated ? <FavouriteParkingToggle facilityId={facility.id} /> : null}
      </header>

      <FacilityOccupancySection
        facility={facility}
        occupancyKind={occupancyKind}
        freshnessClock={freshnessClock}
      />

      <MunicipalFacilityLocationSection
        facility={facility}
        facilityTitle={title}
      />

      <FacilityInfoSection facility={facility} closed={municipalClosedNow(facility, freshnessClock)} />
      <FacilitySourceSection facility={facility} />
      <p className="m-0 px-md text-body-sm">
        <a
          href={`mailto:${SUPPORT_CONTACT_EMAIL}?subject=${encodeURIComponent(
            t('municipal.detail.wrongDataSubject', { name: title, id: facility.id }),
          )}`}
          className="inline-block break-words py-1 font-semibold text-primary hover:underline"
        >
          {t('municipal.detail.wrongData', { email: SUPPORT_CONTACT_EMAIL })}
        </a>
      </p>
    </article>
  );
}

/**
 * Dedicated municipal facility detail (`/facilities/:facilityId`) — WEB-MUNI-02 / WEB-MUNI-10D.
 * Read-only; loads only `GET /parking/facilities/{id}`. Gated by municipal discovery flag.
 * A visit that comes from the map brings, in its history entry, the distance the map showed and
 * the map's query string, so the link back opens the map as it was left. The URL holds neither.
 */
export function MunicipalFacilityDetailPage({
  municipalDiscoveryEnabled = frontendConfig.features.municipalDiscovery,
}: {
  /** Test override for `VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED`. */
  municipalDiscoveryEnabled?: boolean;
} = {}) {
  const { t } = useTranslation('map');
  const { facilityId } = useParams<{ facilityId: string }>();
  const { mapSearch, distanceMeters } = readMapLinkState(useLocation().state);
  const idValid = Boolean(facilityId && isValidRouteParameter('uuid', facilityId));
  const detailQuery = useMunicipalFacilityDetailQuery(idValid ? facilityId! : null, {
    enabled: municipalDiscoveryEnabled && idValid,
  });
  const facilityGone = isParkioApiError(detailQuery.error) && detailQuery.error.status === 404;

  return (
    <div className="mx-auto w-full max-w-3xl px-md py-lg text-on-background md:px-xl">
      <nav className="mb-lg">
        <Link
          to={{ pathname: '/map', search: mapSearch }}
          onClick={() => {
            trackProductEvent('returned_to_map');
          }}
          className={cn(
            'inline-flex items-center gap-xs rounded-full px-sm py-xs text-label-md',
            'text-on-surface-variant no-underline transition-colors duration-std',
            'hover:bg-surface-container hover:text-primary',
          )}
        >
          <Icon name="arrow_back" className="text-[1rem] leading-none" />
          {t('municipal.detail.backToMap')}
        </Link>
      </nav>

      {!municipalDiscoveryEnabled ? (
        <div data-testid="municipal-facility-detail-disabled">
          <Surface level="raised" className="rounded-3xl p-xl">
            <EmptyState
              icon="garage"
              title={t('municipal.detail.disabledTitle')}
              description={t('municipal.detail.disabledDescription')}
            />
          </Surface>
        </div>
      ) : !idValid ? (
        <div data-testid="municipal-facility-detail-invalid">
          <Surface level="raised" className="rounded-3xl p-xl">
            <EmptyState
              icon="search_off"
              title={t('municipal.detail.invalidIdTitle')}
              description={t('municipal.detail.invalidIdDescription')}
            />
          </Surface>
        </div>
      ) : detailQuery.data && !facilityGone ? (
        // A failed refresh keeps the facility on screen, as the map lists do.
        <>
          {detailQuery.isError ? (
            <RefreshFailedNotice
              testId="municipal-facility-refresh-failed"
              message={t('municipal.detail.refreshFailed')}
              retryLabel={t('discovery.refreshRetry')}
              onRetry={() => void detailQuery.refetch()}
              className="mb-md"
            />
          ) : null}
          <FacilityDetailBody
            // Another car park, by the browser's Back menu: a press or a failure stays with the one it was for.
            key={facilityId}
            facility={detailQuery.data}
            distanceMeters={distanceMeters}
            receivedAtMs={detailQuery.dataUpdatedAt}
          />
        </>
      ) : detailQuery.isPending ? (
        <FacilityDetailSkeleton />
      ) : detailQuery.isError ? (
        <div data-testid="municipal-facility-detail-error">
          <Surface level="raised" className="rounded-3xl p-xl">
            {facilityGone ? (
              <div data-testid="municipal-facility-detail-not-found">
                <EmptyState
                  icon="search_off"
                  title={t('municipal.detail.notFoundTitle')}
                  description={t('municipal.detail.notFoundDescription')}
                />
              </div>
            ) : (
              <FriendlyApiErrorMessage error={detailQuery.error} onRetry={detailQuery.refetch} retrying={detailQuery.isFetching} />
            )}
          </Surface>
        </div>
      ) : null}
    </div>
  );
}
