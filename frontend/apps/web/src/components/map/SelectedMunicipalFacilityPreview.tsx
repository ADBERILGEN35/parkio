import type { MunicipalFacility } from '@parkio/types';
import {
  type MunicipalFreshnessClock,
  municipalClosedNow,
  municipalOccupancyPresentationKind,
} from '@parkio/geo';
import { Button, Icon, IconButton, SoftBadge, cn } from '@parkio/ui';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { hasMunicipalSource } from '@/lib/carParkKind';
import { mapLinkState } from '@/lib/mapSearchUrlState';
import { accessIcon } from '@/lib/municipalAccess';
import { municipalOccupancyAgeLabel, municipalReadingsEnded } from '@/lib/municipalOccupancyAge';
import {
  municipalAvailabilityText,
  municipalClosedText,
  municipalStatusText,
} from '@/lib/municipalOccupancyText';
import { municipalSourceTexts } from '@/lib/municipalSourceText';
import { municipalFeeText, municipalHoursText } from '@/lib/municipalTermsText';
import { openCarParkInMaps } from '@/lib/openCarParkInMaps';
import { formatDistance } from '@/lib/spotDiscovery';
import { trackProductEvent } from '@/services/productAnalytics';
import { DataSourceCredits } from './DataSourceCredits';

/** Beside the maps button, and below it where the two do not fit into one row. */
const DETAILS_CLASS =
  'inline-flex flex-auto items-center justify-center gap-xs rounded-full bg-secondary px-md py-md text-label-md font-semibold text-on-secondary no-underline shadow-md transition-colors hover:bg-secondary/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-secondary focus-visible:ring-offset-2';

export interface SelectedMunicipalFacilityPreviewProps {
  facility: MunicipalFacility;
  distanceMeters?: number | null;
  onClose: () => void;
  className?: string;
  /** "Park here" for a signed-in driver. A slot, so that the public page does not load the code of it. */
  parkHere?: ReactNode;
  /**
   * When set, "View details" invokes this instead of navigating to the
   * facility detail route (anonymous auth-gate / custom owners).
   */
  onViewDetails?: () => void;
  /** Hide the facility detail CTA (e.g. roadside has no facility detail route). */
  showViewDetails?: boolean;
  /**
   * Page clock and the facility query's receive time (#669): ages cached live occupancy and
   * shows how old it is. Omitted → the server's classification, without an age.
   */
  freshnessClock?: MunicipalFreshnessClock;
}

/**
 * Detail panel for a selected municipal facility — separate from community
 * {@link SelectedSpotPreview}. Read-only: no claim / edit / report actions.
 */
export function SelectedMunicipalFacilityPreview({
  facility,
  distanceMeters = null,
  onClose,
  className,
  parkHere,
  onViewDetails,
  showViewDetails = true,
  freshnessClock,
}: SelectedMunicipalFacilityPreviewProps) {
  const { t } = useTranslation('map');
  const { search: mapSearch } = useLocation();
  const municipal = hasMunicipalSource(facility);
  const title =
    facility.displayName?.trim() ||
    facility.addressText?.trim() ||
    t(municipal ? 'municipal.unnamedFacility' : 'assistant.titleFallback.offStreet');
  const occupancyKind = municipalOccupancyPresentationKind(facility, freshnessClock);
  const occupancyAge = municipalOccupancyAgeLabel(facility, occupancyKind, freshnessClock);
  const closed = municipalClosedNow(facility, freshnessClock);
  const availability = municipalAvailabilityText(facility, freshnessClock, t);
  const terms = [
    ['hours', municipalHoursText(facility, closed, t)],
    ['fee', municipalFeeText(facility, t)],
  ] as const;
  const dataSources = municipalSourceTexts(facility, t);
  const hasReading = occupancyKind === 'live' || occupancyKind === 'aging';

  return (
    <div
      role="group"
      aria-label={municipal ? t('municipal.previewAria', { name: title }) : title}
      data-testid="selected-municipal-facility-preview"
      className={cn(
        'pointer-events-auto animate-fade-in-up rounded-3xl glass-panel p-md shadow-deep ring-1 ring-secondary/15',
        className,
      )}
    >
      <div className="flex items-start gap-md">
        <span
          aria-hidden
          className="relative flex h-14 w-14 shrink-0 items-center justify-center tight:hidden rounded-2xl bg-secondary text-on-secondary shadow-md"
        >
          <Icon name="garage" className="text-[1.75rem] leading-none" filled />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-sm">
            <div className="min-w-0">
              <SoftBadge tone="success" icon="garage" className="mb-xs" data-testid="facility-kind">
                {t(municipal ? 'municipal.inventoryLabel' : 'assistant.titleFallback.offStreet')}
              </SoftBadge>
              <p
                className="m-0 line-clamp-2 tight:line-clamp-none text-body-md font-semibold text-on-surface"
                title={title}
              >
                {title}
              </p>
            </div>
            <IconButton
              aria-label={t('preview.closeAria')}
              icon="close"
              variant="ghost"
              onClick={onClose}
              className="-mr-2 -mt-2 h-11 w-11 shrink-0 tight:h-touch tight:w-touch"
            />
          </div>

          <div className="mt-xs flex flex-wrap items-center gap-x-sm gap-y-xs text-label-sm text-on-surface-variant">
            {distanceMeters != null ? (
              <span className="inline-flex items-center gap-xs rounded-full bg-secondary/10 px-sm py-xs font-semibold text-secondary">
                <Icon name="near_me" className="text-[0.875rem] leading-none" />
                {formatDistance(distanceMeters)}
              </span>
            ) : null}
            {/* Closed now: neither who may park there nor how fresh the count is says anything then. */}
            {closed ? (
              <SoftBadge tone="danger" icon="block" data-testid="municipal-closed">
                {municipalClosedText(facility, t)}
              </SoftBadge>
            ) : null}
            {facility.accessClassification && !closed ? (
              <span
                className="inline-flex items-center gap-xs rounded-full bg-surface-container px-sm py-xs font-semibold"
                data-testid="municipal-access-restriction"
              >
                <Icon name={accessIcon(facility.accessClassification)} className="text-[0.875rem] leading-none" />
                {t(`municipal.access.${facility.accessClassification}`)}
              </span>
            ) : null}
            {hasReading && facility.availableSpaces === 0 ? (
              <SoftBadge tone={occupancyKind === 'live' ? 'danger' : 'warning'} data-testid="municipal-full">
                {t('municipal.full')}
              </SoftBadge>
            ) : null}
            {closed ? null : (
              <span
                className="inline-flex items-center gap-xs rounded-full bg-surface-container px-sm py-xs font-semibold"
                data-testid="municipal-occupancy-status"
              >
                <Icon name="schedule" className="text-[0.875rem] leading-none" />
                {municipalStatusText(facility, freshnessClock, t)}
                {occupancyAge
                  ? ` · ${
                      municipalReadingsEnded(facility, occupancyKind, freshnessClock)
                        ? t('municipal.detail.updatedAgo', { time: occupancyAge })
                        : occupancyAge
                    }`
                  : null}
              </span>
            )}
          </div>

          {facility.addressText && facility.displayName ? (
            <p className="m-0 mt-sm text-label-sm text-on-surface-variant">{facility.addressText}</p>
          ) : null}

          <dl className="m-0 mt-sm grid gap-xs text-label-sm text-on-surface">
            {dataSources.length > 0 ? (
              <div className="flex gap-sm tight:flex-col tight:gap-0">
                <dt className="shrink-0 font-medium text-on-surface-variant">
                  {t(dataSources.length > 1 ? 'municipal.dataSources' : 'municipal.dataSource')}
                </dt>
                <dd className="m-0 min-w-0">
                  <span className="block">{dataSources.join(' · ')}</span>
                  <DataSourceCredits />
                </dd>
              </div>
            ) : null}
            {availability ? (
              <div className="flex gap-sm tight:flex-col tight:gap-0">
                <dt className="shrink-0 font-medium text-on-surface-variant">
                  {t('municipal.availability')}
                </dt>
                <dd className="m-0" data-testid="municipal-availability-copy">
                  {availability}
                </dd>
              </div>
            ) : null}
            {terms.map(([term, says]) =>
              says ? (
                <div key={term} className="flex gap-sm tight:flex-col tight:gap-0">
                  <dt className="shrink-0 font-medium text-on-surface-variant">{t(`municipal.${term}.label`)}</dt>
                  <dd className="m-0">{says}</dd>
                </div>
              ) : null,
            )}
            {facility.operatorName ? (
              <div className="flex gap-sm tight:flex-col tight:gap-0">
                <dt className="shrink-0 font-medium text-on-surface-variant">
                  {t('municipal.operator')}
                </dt>
                <dd className="m-0">{facility.operatorName}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      </div>

      {parkHere}

      <div className="mt-sm flex flex-wrap gap-sm">
        {/* The position of a car park is public, so this asks nobody to sign in. */}
        <Button
          variant="secondary"
          className="flex-auto gap-xs px-md font-semibold"
          onClick={() => openCarParkInMaps(facility, t)}
          aria-label={t('municipal.detail.openInMapsA11y')}
          data-testid="municipal-facility-open-in-maps"
        >
          <Icon name="navigation" className="text-[1.125rem] leading-none" />
          {t('municipal.detail.openInMaps')}
        </Button>
        {showViewDetails ? (
          onViewDetails ? (
            <button
              type="button"
              data-testid="municipal-facility-view-details"
              onClick={() => {
                trackProductEvent('facility_detail_opened', { selectionOrigin: 'map' });
                onViewDetails();
              }}
              className={DETAILS_CLASS}
            >
              {t('municipal.viewFacilityDetails')}
            </button>
          ) : (
            <Link
              to={`/facilities/${facility.id}`}
              // In the history entry, not in the URL: a copied link must not show the next
              // reader this user's distance.
              state={mapLinkState(mapSearch, distanceMeters)}
              data-testid="municipal-facility-view-details"
              onClick={() => {
                trackProductEvent('facility_detail_opened', { selectionOrigin: 'map' });
              }}
              className={DETAILS_CLASS}
            >
              {t('municipal.viewFacilityDetails')}
            </Link>
          )
        ) : null}
      </div>
    </div>
  );
}
