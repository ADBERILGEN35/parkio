import {
  isPendingModeration,
  spotFitsVehicle,
  type LegalStatus,
  type PublicSpot,
  type Spot,
  type SpotVehicleType,
  type VehicleType,
} from '@parkio/types';
import {
  Icon,
  IconButton,
  SoftBadge,
  StatusBadge,
  cn,
  getTrustFreshnessVisual,
  type BadgeTone,
} from '@parkio/ui';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { isListedSpot, showsFreshness } from '@/lib/communityWarning';
import { enumLabel, formatInstant, formatNumber, formatRelativeAgo, formatRemaining } from '@/lib/format';
import { freshnessLabel, spotStatusLabel } from '@/lib/localized-status';
import { mapLinkState } from '@/lib/mapSearchUrlState';
import { formatDistance } from '@/lib/spotDiscovery';
import { CommunityWarningNote } from './CommunityWarningNote';
import { ProductCard } from './ProductCard';

const LEGAL_STATUS_TONES: Record<LegalStatus, BadgeTone> = {
  LEGAL: 'success',
  UNCERTAIN: 'warning',
  ILLEGAL_OR_RISKY: 'danger',
};

type OwnerMetrics = Partial<Pick<Spot, 'confidenceScore' | 'verificationCount' | 'filledReportCount'>>;

function readOwnerMetrics(spot: PublicSpot): OwnerMetrics {
  const raw = spot as PublicSpot & OwnerMetrics;
  return {
    confidenceScore: typeof raw.confidenceScore === 'number' ? raw.confidenceScore : undefined,
    verificationCount: typeof raw.verificationCount === 'number' ? raw.verificationCount : undefined,
    filledReportCount: typeof raw.filledReportCount === 'number' ? raw.filledReportCount : undefined,
  };
}

export interface SpotResultCardProps {
  spot: PublicSpot;
  className?: string;
  compact?: boolean;
  showOwnerMetrics?: boolean;
  /** Current user's saved vehicle type, when already available from user-service. */
  userVehicleType?: VehicleType | null;
  /** Straight-line distance from the search center, in meters (discovery mode). */
  distanceMeters?: number | null;
  /** Highlight as the currently selected result. */
  selected?: boolean;
  /** When provided, renders a "Show on map" control that selects this spot. */
  onSelect?: () => void;
  /**
   * Clock for the remaining-time and freshness labels (#669). The lists pass a ticking
   * clock so "4 dk kaldı" counts down; without it the labels use the time of render.
   */
  nowMs?: number;
  /**
   * The map page's query string, passed by the map lists: the spot page links back to that search,
   * with the distance this card shows. Read once by the list, so the memoised cards do not repaint
   * on every URL change.
   */
  mapSearch?: string;
  /** One line under the status for the owner, such as why a spot was not published. */
  note?: ReactNode;
  /** The badge's words where the status alone does not say it, such as for a share taken back. */
  statusLabel?: string;
}

function SpotResultCardImpl({
  spot,
  className,
  compact = false,
  showOwnerMetrics = false,
  userVehicleType = null,
  distanceMeters = null,
  selected = false,
  onSelect,
  nowMs,
  mapSearch,
  note,
  statusLabel,
}: SpotResultCardProps) {
  const { t } = useTranslation(['map', 'parking', 'common']);
  const now = nowMs === undefined ? new Date() : new Date(nowMs);
  // Nobody has confirmed a spot that is still waiting on moderation, or whose review failed, so
  // it has no freshness: it shows its real age, the time since it was submitted (#808).
  const awaitingReview = isPendingModeration(spot.status);
  // A rejected spot was never published either: no freshness, no lifetime.
  const showsSubmissionAge =
    awaitingReview || spot.status === 'REVIEW_FAILED' || spot.status === 'REJECTED';
  const listed = isListedSpot(spot);
  const freshness = showsFreshness(spot) ? getTrustFreshnessVisual(spot.updatedAt, now) : null;
  const ownerMetrics = showOwnerMetrics ? readOwnerMetrics(spot) : {};
  const address = spot.addressText ?? `${spot.latitude}, ${spot.longitude}`;
  const discovery = typeof onSelect === 'function';
  // From a map list the spot page links back to the same map search.
  const detailState =
    discovery && mapSearch !== undefined ? mapLinkState(mapSearch, distanceMeters) : undefined;
  const compatibility = getVehicleCompatibility(spot.suitableVehicleTypes, userVehicleType, t);

  return (
    <ProductCard
      interactive
      selected={selected}
      className={cn(
        discovery
          ? 'rounded-2xl p-sm'
          : compact
            ? 'rounded-xl p-md'
            : 'rounded-[1.5rem] p-md',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-xs tight:flex-wrap">
        <Link
          to={`/spots/${spot.id}`}
          state={detailState}
          className="-my-1 block min-w-0 flex-1 break-words py-1 tight:basis-full text-body-md font-semibold leading-snug text-on-surface no-underline hover:text-primary hover:underline"
        >
          {address}
        </Link>
        <div className="flex shrink-0 items-center gap-xs tight:shrink tight:flex-wrap">
          {distanceMeters !== null ? (
            <span className="inline-flex items-center gap-0.5 whitespace-nowrap rounded-full bg-primary/10 px-sm py-xs text-label-sm font-semibold text-primary">
              <Icon name="near_me" className="text-[0.8125rem] leading-none" />
              {formatDistance(distanceMeters)}
            </span>
          ) : null}
          <StatusBadge status={spot.status} label={statusLabel ?? spotStatusLabel(spot.status, t)} />
        </div>
      </div>

      {showsSubmissionAge ? (
        <p className="m-0 mt-xs flex items-center gap-xs text-label-sm font-semibold text-on-surface-variant">
          <Icon name={awaitingReview ? 'hourglass_top' : 'history'} className="text-[0.875rem] leading-none" />
          {t('spotDetail.submittedAgo', {
            ns: 'parking',
            time: formatRelativeAgo(spot.createdAt, undefined, now),
          })}
        </p>
      ) : (
        <p
          className={cn(
            'm-0 mt-xs flex items-center gap-xs text-label-sm font-semibold',
            freshness?.className ?? 'text-on-surface-variant',
          )}
        >
          <Icon name={freshness?.icon ?? 'history'} className="text-[0.875rem] leading-none" />
          {freshness ? `${freshnessLabel(freshness.freshness, t)} · ` : ''}
          {t('spotDetail.updatedAgo', {
            ns: 'parking',
            time: formatRelativeAgo(spot.updatedAt, undefined, now),
          })}
        </p>
      )}

      {note}
      <CommunityWarningNote spot={spot} className="mt-xs" />

      {/* The status decides whether time is left: a taken spot keeps its `expiresAt`, and a spot that
          never got a lifetime has none. */}
      {spot.expiresAt && (listed || spot.status === 'EXPIRED') ? (
        <p className="m-0 mt-xs flex items-center gap-xs text-label-sm text-on-surface-variant">
          <Icon name="schedule" className="text-[0.875rem] leading-none" />
          {/* Whether a listed spot is over comes from the server: past its end it is in its last minute. */}
          {listed
            ? `${formatRemaining(spot.expiresAt, undefined, new Date(Math.min(now.getTime(), Date.parse(spot.expiresAt) - 1)))} · `
            : ''}
          {t(listed ? 'spotDetail.expiresAt' : 'spotDetail.endedAt', {
            ns: 'parking',
            time: formatInstant(spot.expiresAt),
          })}
        </p>
      ) : null}

      {spot.description ? (
        <p className={cn('m-0 text-body-md text-on-surface-variant', discovery ? 'mt-xs line-clamp-1' : 'mt-sm line-clamp-2')}>
          {spot.description}
        </p>
      ) : null}

      <div className="mt-xs flex flex-wrap items-center gap-xs">
        {spot.suitableVehicleTypes.map((type) => (
          <span
            key={type}
            className="rounded-full bg-surface-container px-sm py-xs text-label-sm text-on-surface-variant"
          >
            {enumLabel(type, t)}
          </span>
        ))}
        {compatibility ? (
          <span
            className={cn(
              'inline-flex items-center gap-0.5 rounded-full px-sm py-xs text-label-sm font-semibold',
              compatibility.compatible
                ? 'bg-success/10 text-success'
                : 'bg-warning/10 text-warning',
            )}
          >
            <Icon
              name={compatibility.compatible ? 'check_circle' : 'info'}
              className="text-[0.875rem] leading-none"
            />
            {compatibility.label}
          </span>
        ) : null}
        <span className="rounded-full bg-surface-container px-sm py-xs text-label-sm text-on-surface-variant">
          {enumLabel(spot.parkingContext, t, ['parkingContext'])}
        </span>
        <SoftBadge tone={LEGAL_STATUS_TONES[spot.legalStatus]}>
          {enumLabel(spot.legalStatus, t, ['legalStatus'])}
        </SoftBadge>
      </div>

      {showOwnerMetrics ? (
        <div className="mt-sm flex flex-wrap gap-md text-label-sm text-on-surface-variant">
          {ownerMetrics.verificationCount !== undefined ? (
            <span className="flex items-center gap-xs">
              <Icon name="verified" className="text-[0.875rem] leading-none" />
              {t('spotDetail.verifications', {
                ns: 'parking',
                count: ownerMetrics.verificationCount,
              })}
            </span>
          ) : null}
          {ownerMetrics.confidenceScore !== undefined ? (
            <span className="flex items-center gap-xs">
              <Icon name="speed" className="text-[0.875rem] leading-none" />
              {t('spotDetail.confidenceValue', {
                ns: 'parking',
                score: confidenceText(ownerMetrics.confidenceScore),
              })}
            </span>
          ) : null}
          {ownerMetrics.filledReportCount !== undefined ? (
            <span className="flex items-center gap-xs">
              <Icon name="report" className="text-[0.875rem] leading-none" />
              {t('spotDetail.filledReports', {
                ns: 'parking',
                count: ownerMetrics.filledReportCount,
              })}
            </span>
          ) : null}
        </div>
      ) : null}

      {discovery ? (
        <div className="mt-sm flex items-center gap-sm">
          <Link
            to={`/spots/${spot.id}`}
            state={detailState}
            className="inline-flex flex-1 items-center justify-center gap-xs rounded-full bg-primary px-md py-sm text-label-md font-semibold text-on-primary no-underline shadow-sm transition-colors hover:bg-primary-container focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/30"
          >
            <Icon name="arrow_forward" className="text-[1rem] leading-none" />
            {t('preview.viewDetails')}
          </Link>
          <IconButton
            aria-label={t('preview.showOnMapAria', { address })}
            aria-pressed={selected}
            icon="map"
            variant="tonal"
            filled={selected}
            onClick={onSelect}
            className={cn(selected && 'bg-primary/10 text-primary')}
          />
        </div>
      ) : null}
    </ProductCard>
  );
}

/** Memoized: discovery lists re-render on sort/filter; only changed cards repaint. */
export const SpotResultCard = memo(SpotResultCardImpl);

/** The server's score is a share (1 is full confidence), shown as a percentage. */
function confidenceText(score: number): string {
  return score <= 1 ? formatNumber(score, { style: 'percent' }) : String(score);
}

/** The badge for the saved vehicle; the fit itself is the shared mapping in `@parkio/types` (#811). */
function getVehicleCompatibility(
  spotTypes: SpotVehicleType[],
  userVehicleType: VehicleType | null,
  t: (key: string, options?: Record<string, unknown>) => string,
): { compatible: boolean; label: string } | null {
  if (!userVehicleType) return null;
  const compatible = spotFitsVehicle(spotTypes, userVehicleType);
  const vehicle = enumLabel(userVehicleType, t);
  return {
    compatible,
    label: compatible
      ? t('preview.fitsYour', { vehicle })
      : t('preview.notListedFor', { vehicle }),
  };
}
