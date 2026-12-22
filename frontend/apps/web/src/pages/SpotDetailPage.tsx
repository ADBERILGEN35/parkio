import { zodResolver } from '@hookform/resolvers/zod';
import { isParkioApiError, type ParkioApiError } from '@parkio/api-client';
import {
  MODERATION_REASONS,
  VERIFICATION_RESULTS,
  isPendingModeration,
  type LegalStatus,
  type PublicSpot,
  type Spot,
} from '@parkio/types';
import {
  Button,
  EmptyState,
  Icon,
  SkeletonBlock,
  SoftBadge,
  SpotDetailSkeleton,
  StatusBadge,
  Surface,
  cn,
  getTrustFreshnessVisual,
  type BadgeTone,
} from '@parkio/ui';
import {
  reportSpotFormSchema,
  verifySpotSchema,
  type ReportSpotFormValues,
  type VerifySpotFormValues,
} from '@parkio/validation';
import { useId, useRef, useState, type ReactNode } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router-dom';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { LazySpotMap as SpotMap } from '@/components/map/lazyMaps';
import { RefreshFailedNotice } from '@/components/map/RefreshFailedNotice';
import { InlineConfirmPanel } from '@/components/parking/InlineConfirmPanel';
import { useNowTicker } from '@/components/parking/useNowTicker';
import { CommunityWarningNote } from '@/components/product/CommunityWarningNote';
import { LateRejectionNote } from '@/components/product/LateRejectionNote';
import { SpotRejectionPanel } from '@/components/product/SpotRejectionPanel';
import {
  useOwnSpotQuery,
  useSpotDetailQuery,
  useSpotMediaAccessUrlQuery,
} from '@/data/hooks/useParkingQueries';
import {
  useClaimSpotMutation,
  useReportSpotMutation,
  useVerifySpotMutation,
} from '@/data/hooks/useParkingMutations';
import { useActiveParkingSessionQuery } from '@/data/hooks/useParkingSessionQueries';
import { claimUndoTime } from '@/data/parking/claimUndo';
import { mapParkingActionError, mapParkingReportError } from '@/data/parking/errors';
import { isActiveParkingSessionConflict } from '@/data/parking/sessionErrors';
import { parkingKeys } from '@/data/keys';
import { refetchActiveParkingSession } from '@/data/parking/sessionCache';
import { isListedSpot, showsFreshness } from '@/lib/communityWarning';
import { enumLabel, formatInstant, formatNumber, formatRelativeAgo, formatRemaining } from '@/lib/format';
import { freshnessLabel, spotDisplayStatusLabel } from '@/lib/localized-status';
import { readMapLinkState } from '@/lib/mapSearchUrlState';
import { formatDistance } from '@/lib/spotDiscovery';
import { showError, showInfo, showSuccess } from '@/lib/toast';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useQueryClient } from '@tanstack/react-query';

/** Owner-only metrics that may appear on SpotResponse but not PublicSpotResponse. */
type OptionalSpotMetrics = Partial<
  Pick<Spot, 'confidenceScore' | 'verificationCount' | 'filledReportCount'>
>;

function readOptionalMetrics(spot: PublicSpot): OptionalSpotMetrics {
  const raw = spot as PublicSpot & OptionalSpotMetrics;
  return {
    confidenceScore:
      typeof raw.confidenceScore === 'number' ? raw.confidenceScore : undefined,
    verificationCount:
      typeof raw.verificationCount === 'number' ? raw.verificationCount : undefined,
    filledReportCount:
      typeof raw.filledReportCount === 'number' ? raw.filledReportCount : undefined,
  };
}

/**
 * Spot Detail Premium (`/spots/:spotId`): immersive split layout inside AppShell —
 * dominant photo hero + detail column on the left, sticky trust/status + action
 * panel on the right (desktop). Mobile stacks hero → summary → actions → details → map.
 * All data from `GET /parking/spots/{id}`; photo via parking-mediated signed URL only.
 */
export function SpotDetailPage() {
  const { spotId = '' } = useParams<{ spotId: string }>();
  // Another spot opened from here, by a notification, starts afresh: nothing typed goes along to it.
  return <SpotDetail key={spotId} spotId={spotId} />;
}

function SpotDetail({ spotId }: { spotId: string }) {
  const { t } = useTranslation('parking');
  // Back to the same map search the user came from; a copied link has none and opens the map plainly.
  // The result card hands over its distance too (VWB-01); a copied link has none and shows none.
  const { mapSearch, distanceMeters } = readMapLinkState(useLocation().state);
  const backToMap = { pathname: '/map', search: mapSearch };

  const spotQuery = useSpotDetailQuery(spotId);
  // Held here, so that what was typed stays when the spot ends and the page changes around the form.
  const report = useSpotReport(spotId);
  const now = useNowTicker(spotQuery.data !== undefined, REMAINING_TICK_MS);
  // A spot that expired or was taken answers 404; a malformed id never reaches the server.
  const gone =
    isParkioApiError(spotQuery.error) &&
    (spotQuery.error.status === 404 || spotQuery.error.code === 'INVALID_PATH_ID');

  return (
    <div className="mx-auto w-full max-w-7xl px-md py-lg text-on-background md:px-xl">
      <nav className="mb-lg">
        <Link
          to={backToMap}
          className="inline-flex items-center gap-xs rounded-full px-sm py-xs text-label-md text-on-surface-variant no-underline transition-colors duration-std hover:bg-surface-container hover:text-primary"
        >
          <Icon name="arrow_back" className="text-[16px] leading-none" />
          {t('spotDetail.backToMap')}
        </Link>
      </nav>

      {spotQuery.isError && spotQuery.data && !gone ? (
        <RefreshFailedNotice
          testId="refresh-failed"
          message={t('spotDetail.refreshFailed')}
          retryLabel={t('map:discovery.refreshRetry')}
          onRetry={() => void spotQuery.refetch()}
          className="mb-md"
        />
      ) : null}

      {spotQuery.isPending ? (
        <SpotDetailSkeleton />
      ) : gone || spotQuery.data === undefined ? (
        // A failed background refresh keeps the loaded spot on screen; only "gone" replaces it.
        <Surface level="raised" className="rounded-3xl p-xl">
          {gone ? (
            <>
              <EmptyState
                icon="search_off"
                title={t('spotDetail.notFound')}
                description={t('spotDetail.spotGone')}
                action={
                  <Link to={backToMap} className="text-primary">
                    {t('spotDetail.backToMap')}
                  </Link>
                }
              />
              {/* It ended while the page was open: what was wrong with it can still be reported. */}
              {spotQuery.data ? <EndedSpotReport spot={spotQuery.data} report={report} /> : null}
            </>
          ) : (
            <FriendlyApiErrorMessage error={spotQuery.error} onRetry={spotQuery.refetch} retrying={spotQuery.isFetching} />
          )}
        </Surface>
      ) : (
        <div className="flex flex-col gap-lg lg:flex-row lg:items-start">
          {/* `contents` on mobile flattens children for ordering; becomes flex-col on lg */}
          <div className="contents lg:flex lg:min-w-0 lg:flex-1 lg:flex-col lg:gap-lg">
            <SpotPhotoHero spotId={spotId as string} />

            <div className="order-3 flex flex-col gap-lg lg:order-none">
              <SpotOverviewSection spot={spotQuery.data} />
              <SpotAttributesSection spot={spotQuery.data} />
              <CommunitySignalSection spot={spotQuery.data} />
            </div>

            <div className="order-4 lg:order-none">
              <SpotMapSection spot={spotQuery.data} />
            </div>
          </div>

          {/* Mobile order-2: summary + actions between hero and details; desktop sticky right rail */}
          <aside className="order-2 flex w-full shrink-0 flex-col gap-lg lg:order-none lg:w-[400px]">
            <div className="flex flex-col gap-lg lg:sticky lg:top-20">
              <TrustStatusPanel spot={spotQuery.data} now={now} distanceMeters={distanceMeters} />
              <PremiumActionCard spot={spotQuery.data} report={report} />
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

/** How often the remaining time is redrawn; the server state itself is polled by the query. */
const REMAINING_TICK_MS = 15_000;

/**
 * Remaining lifetime text: nothing counts down on a spot that is over. The device clock only
 * redraws this text; whether the spot is over comes from the server (its status, a 404 on the
 * next poll or a refused action), because a phone clock that runs fast would end it too early.
 * So a live spot whose time is up on this clock reads "less than a minute left", not "expired".
 */
function lifetimeText(spot: PublicSpot, now: number, t: (key: string) => string): string {
  if (spot.status === 'REVIEW_FAILED' || (spot.status === 'REJECTED' && !spot.expiresAt)) {
    return t('spotDetail.notPublished');
  }
  // A taken or expired spot keeps its `expiresAt`: the status decides, not the date.
  if (TERMINAL_STATUSES.includes(spot.status)) return t('spotDetail.lifetimeEnded');
  if (isPendingModeration(spot.status)) return t('spotDetail.lifetimeNotStarted');
  if (!isListedSpot(spot)) return t('spotDetail.notListed');
  if (!spot.expiresAt) return t('spotDetail.lifetimeNotStarted');
  const remainingMs = Date.parse(spot.expiresAt) - now;
  if (remainingMs < 60_000) return t('spotDetail.lessThanMinuteLeft');
  return formatRemaining(spot.expiresAt, undefined, new Date(now));
}

const LEGAL_STATUS_TONES: Record<LegalStatus, BadgeTone> = {
  LEGAL: 'success',
  UNCERTAIN: 'warning',
  ILLEGAL_OR_RISKY: 'danger',
};

/** Premium raised surface wrapper — rounded-3xl + shadow-deep. */
function PremiumSection({
  title,
  icon,
  description,
  children,
  className,
}: {
  title: string;
  icon?: string;
  description?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Surface level="raised" className={cn('rounded-3xl p-lg', className)}>
      <div className="mb-md flex flex-wrap items-start justify-between gap-sm">
        <div className="min-w-0">
          <h2 className="m-0 flex items-center gap-sm text-title-lg text-on-surface">
            {icon ? <Icon name={icon} className="text-primary" /> : null}
            {title}
          </h2>
          {description ? (
            <p className="m-0 mt-xs text-body-md text-on-surface-variant">{description}</p>
          ) : null}
        </div>
      </div>
      {children}
    </Surface>
  );
}

/** Sticky trust/status panel — only fields present on the spot response. */
function TrustStatusPanel({
  spot,
  now,
  distanceMeters,
}: {
  spot: PublicSpot;
  now: number;
  distanceMeters: number | null;
}) {
  const { t } = useTranslation('parking');
  const freshness = showsFreshness(spot) ? getTrustFreshnessVisual(spot.updatedAt) : null;
  const metrics = readOptionalMetrics(spot);
  // A pending spot has not started its visibility window, so `expiresAt` is null —
  // showing it as a countdown would be a lie. A spot whose review failed never will.
  const awaitingReview = isPendingModeration(spot.status);
  const reviewFailed = spot.status === 'REVIEW_FAILED';
  const lifetime = lifetimeText(spot, now, t);
  // Nobody has confirmed a spot that is still waiting on moderation, whose review failed or that was
  // rejected, so it has no freshness: it shows its real age, the time since it was submitted (#808).
  const showsSubmissionAge = awaitingReview || reviewFailed || spot.status === 'REJECTED';
  const age = showsSubmissionAge
    ? t('spotDetail.submittedAgo', { time: formatRelativeAgo(spot.createdAt) })
    : t('spotDetail.updatedAgo', { time: formatRelativeAgo(spot.updatedAt) });

  return (
    <Surface level="raised" className="rounded-3xl p-lg shadow-deep">
      <div className="flex flex-wrap items-center gap-sm">
        <StatusBadge status={spot.status} label={spotDisplayStatusLabel(spot.status, spot.rejection, t)} />
        {freshness ? (
          <span
            className={cn(
              'inline-flex items-center gap-xs text-label-sm font-semibold',
              freshness.className,
            )}
          >
            <Icon name={freshness.icon} className="text-[14px] leading-none" />
            {freshnessLabel(freshness.freshness, t)}
          </span>
        ) : null}
        <SoftBadge tone={LEGAL_STATUS_TONES[spot.legalStatus]}>
          {enumLabel(spot.legalStatus, t, ['legalStatus'])}
        </SoftBadge>
        {distanceMeters != null ? (
          <span
            className="inline-flex items-center gap-xs rounded-full bg-secondary/10 px-sm py-xs text-label-sm font-semibold text-secondary"
            data-testid="spot-distance"
          >
            <Icon name="near_me" className="text-[14px] leading-none" />
            <span className="sr-only">{`${t('spotDetail.distance')} `}</span>
            {formatDistance(distanceMeters)}
          </span>
        ) : null}
      </div>

      {/* The page's title; a long link or code in the address wraps instead of widening the page. */}
      <h1 className="m-0 mt-md text-headline-md text-on-surface [overflow-wrap:anywhere]">
        {spot.addressText ?? `${spot.latitude}, ${spot.longitude}`}
      </h1>

      <p className="m-0 mt-xs flex items-center gap-xs text-label-sm text-on-surface-variant">
        <Icon name="schedule" className="text-[14px] leading-none" />
        {lifetime} · {age}
      </p>

      <CommunityWarningNote spot={spot} className="mt-sm" />

      {reviewFailed ? (
        // Not phrased as a rejection: the review did not finish in time, which is the
        // platform's failure, so the owner is invited to share again (as on mobile).
        <div className="mt-md flex gap-sm rounded-2xl bg-surface-container-low px-md py-sm">
          <Icon name="error" className="text-error" />
          <div className="min-w-0">
            <p className="m-0 text-body-md font-semibold text-on-surface">
              {t('spotDetail.reviewFailedTitle')}
            </p>
            <p className="m-0 mt-xs text-body-md text-on-surface-variant">
              {t('spotDetail.reviewFailedBody')}
            </p>
          </div>
        </div>
      ) : null}

      {spot.rejection ? (
        <div className="mt-md">
          <SpotRejectionPanel
            // The owner sees the decision, never which staff account made it.
            rejection={{ ...spot.rejection, rejectedBy: null }}
            status={spot.status}
            confidenceScore={metrics.confidenceScore}
          />
        </div>
      ) : null}

      <div className="mt-lg grid grid-cols-2 gap-sm">
        <TrustTile label={t('spotDetail.expires')} value={lifetime} />
        <TrustTile
          label={t('spotDetail.parkingContext')}
          value={enumLabel(spot.parkingContext, t, ['parkingContext'])}
        />
        {metrics.confidenceScore !== undefined ? (
          <TrustTile
            label={t('spotDetail.confidence')}
            value={
              metrics.confidenceScore <= 1
                ? formatNumber(metrics.confidenceScore, { style: 'percent' })
                : String(metrics.confidenceScore)
            }
          />
        ) : null}
        {metrics.verificationCount !== undefined ? (
          <TrustTile
            label={t('spotDetail.verificationsLabel')}
            value={String(metrics.verificationCount)}
          />
        ) : null}
        {metrics.filledReportCount !== undefined ? (
          <TrustTile
            label={t('spotDetail.filledReportsLabel')}
            value={String(metrics.filledReportCount)}
          />
        ) : null}
      </div>

      {spot.suitableVehicleTypes.length > 0 ? (
        <div className="mt-md">
          <p className="m-0 mb-xs text-label-sm uppercase tracking-wider text-on-surface-variant">
            {t('spotDetail.suitableFor')}
          </p>
          <div className="flex flex-wrap gap-xs">
            {spot.suitableVehicleTypes.map((type) => (
              <span
                key={type}
                className="inline-flex items-center gap-xs rounded-full bg-surface-container px-sm py-xs text-label-sm text-on-surface-variant"
              >
                <Icon name="directions_car" className="text-[14px] leading-none" />
                {enumLabel(type, t)}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </Surface>
  );
}

function TrustTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-surface-container-low p-sm">
      <p className="m-0 text-label-sm uppercase tracking-wider text-on-surface-variant">{label}</p>
      <p className="m-0 mt-xs text-body-md font-semibold text-on-surface">{value}</p>
    </div>
  );
}

/**
 * Dominant photo hero — signed URL via parking-mediated endpoint only.
 * Loading and unavailable states never hide spot details elsewhere on the page.
 */
function SpotPhotoHero({ spotId }: { spotId: string }) {
  const { t } = useTranslation('parking');
  const mediaQuery = useSpotMediaAccessUrlQuery(spotId);
  // The photo did not load: show the placeholder, not a broken image.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const imageFailed = mediaQuery.data !== undefined && failedUrl === mediaQuery.data.accessUrl;
  // The answer may carry the same address (links are signed for a window): forget that it failed, so
  // the photo is asked for again.
  const retry = () => void mediaQuery.refetch().then(() => setFailedUrl(null));
  // The first failure is usually an expired link: ask for a fresh one once, then show the retry.
  const autoRefreshedRef = useRef(false);
  const onImageError = (url: string) => {
    setFailedUrl(url);
    if (autoRefreshedRef.current) return;
    autoRefreshedRef.current = true;
    retry();
  };

  return (
    <section className="overflow-hidden rounded-3xl shadow-deep ring-1 ring-outline-variant/10">
      {mediaQuery.isPending ? (
        <div className="aspect-[4/3] bg-surface-container-low md:aspect-[16/9]" role="status" aria-label={t("spotDetail.loadingPhoto")}>
          <SkeletonBlock className="h-full w-full" rounded="sm" />
        </div>
      ) : mediaQuery.data === undefined || imageFailed ? (
        // A link that could not be renewed takes nothing from a photo that is on screen.
        <div className="flex aspect-[4/3] flex-col items-center justify-center gap-md bg-surface-container-low p-lg md:aspect-[16/9]">
          <EmptyState
            icon="no_photography"
            title={t("spotDetail.photoUnavailable")}
            description={t("spotDetail.photoUnavailableDesc")}
            action={
              <Button
                variant="secondary"
                onClick={retry}
                disabled={mediaQuery.isFetching}
              >
                {mediaQuery.isFetching ? t('spotDetail.retrying') : t('spotDetail.retry')}
              </Button>
            }
          />
        </div>
      ) : (
        <>
          <img
            src={mediaQuery.data.accessUrl}
            onError={() => onImageError(mediaQuery.data.accessUrl)}
            alt={t("spotDetail.photoAlt")}
            className="aspect-[4/3] w-full bg-surface-container object-cover md:aspect-[16/9]"
          />
          <div className="glass-panel flex flex-wrap items-center justify-between gap-sm border-t border-outline-variant/10 px-lg py-md">
            <p className="m-0 text-label-sm text-on-surface-variant">
              {t('spotDetail.photoExpires', { time: formatInstant(mediaQuery.data.expiresAt) })}
            </p>
            <Button
              variant="secondary"
              onClick={() => mediaQuery.refetch()}
              disabled={mediaQuery.isFetching}
            >
              {mediaQuery.isFetching ? t('spotDetail.refreshing') : t('spotDetail.refreshPhoto')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-2xl bg-surface-container-low p-md">
      <p className="m-0 text-label-sm uppercase tracking-wider text-on-surface-variant">{label}</p>
      <p className="m-0 mt-xs text-body-md text-on-surface">{children}</p>
    </div>
  );
}

function SpotOverviewSection({ spot }: { spot: PublicSpot }) {
  const { t } = useTranslation('parking');
  return (
    <PremiumSection title={t("spotDetail.overview")} icon="description">
      <div className="flex flex-col gap-sm">
        <DetailRow label={t("spotDetail.address")}>{spot.addressText ?? '—'}</DetailRow>
        <DetailRow label={t("spotDetail.description")}>{spot.description ?? '—'}</DetailRow>
        <DetailRow label={t("spotDetail.coordinates")}>
          {spot.latitude}, {spot.longitude}
        </DetailRow>
      </div>
    </PremiumSection>
  );
}

function SpotAttributesSection({ spot }: { spot: PublicSpot }) {
  const { t } = useTranslation('parking');
  return (
    <PremiumSection title={t("spotDetail.parkingAttributes")} icon="local_parking">
      <div className="flex flex-wrap items-center gap-xs">
        <span className="rounded-full bg-surface-container px-sm py-xs text-label-sm text-on-surface-variant">
          {enumLabel(spot.parkingContext, t, ['parkingContext'])}
        </span>
        <SoftBadge tone={LEGAL_STATUS_TONES[spot.legalStatus]}>
          {enumLabel(spot.legalStatus, t, ['legalStatus'])}
        </SoftBadge>
        {spot.manualLocationEdited ? (
          <span className="rounded-full bg-surface-container px-sm py-xs text-label-sm text-on-surface-variant">
            {t('spotDetail.locationAdjusted')}
          </span>
        ) : null}
        {spot.violationReasons.map((reason) => (
          <SoftBadge key={reason} tone="danger" icon="warning">
            {enumLabel(reason, t, ['violationReason'])}
          </SoftBadge>
        ))}
      </div>

      <h3 className="m-0 mb-sm mt-lg text-body-md font-semibold text-on-surface">
        {t('spotDetail.vehicleSuitability')}
      </h3>
      <div className="flex flex-wrap items-center gap-xs">
        {spot.suitableVehicleTypes.length === 0 ? (
          <span className="text-body-md text-on-surface-variant">—</span>
        ) : (
          spot.suitableVehicleTypes.map((type) => (
            <span
              key={type}
              className="inline-flex items-center gap-xs rounded-full bg-surface-container px-sm py-xs text-label-sm text-on-surface-variant"
            >
              <Icon name="directions_car" className="text-[14px] leading-none" />
              {enumLabel(type, t)}
            </span>
          ))
        )}
      </div>
    </PremiumSection>
  );
}

/**
 * Compact community signal — not a verification timeline (no history endpoint).
 * Uses only timestamps and optional counts from the spot record.
 */
function CommunitySignalSection({ spot }: { spot: PublicSpot }) {
  const { t } = useTranslation('parking');
  const metrics = readOptionalMetrics(spot);

  return (
    <PremiumSection
      title={t("spotDetail.communitySignal")}
      icon="groups"
      description={t("spotDetail.communitySignalDesc")}
    >
      <div className="flex flex-col gap-sm">
        <SignalRow icon="update" label={t("spotDetail.lastUpdated")} value={formatInstant(spot.updatedAt)} />
        <SignalRow icon="add_circle" label={t("spotDetail.created")} value={formatInstant(spot.createdAt)} />
        <SignalRow
          icon="timer"
          label={t("spotDetail.expires")}
          value={
            spot.expiresAt && (isListedSpot(spot) || spot.status === 'EXPIRED')
              ? formatInstant(spot.expiresAt)
              : lifetimeText(spot, Date.now(), t)
          }
        />
        {metrics.verificationCount !== undefined ? (
          <SignalRow
            icon="verified"
            label={t("spotDetail.verificationCount")}
            value={String(metrics.verificationCount)}
          />
        ) : null}
        {metrics.filledReportCount !== undefined ? (
          <SignalRow
            icon="report"
            label={t("spotDetail.filledReportCount")}
            value={String(metrics.filledReportCount)}
          />
        ) : null}
      </div>
      <p className="m-0 mt-md text-label-sm text-on-surface-variant">
        {t('spotDetail.freshnessNote')}
      </p>
    </PremiumSection>
  );
}

function SignalRow({ icon, label, value }: { icon: string; label: string; value: string }) {
  return (
    <div className="flex items-center gap-md rounded-2xl bg-surface-container-low px-md py-sm">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-container-high">
        <Icon name={icon} className="text-[18px] leading-none text-primary" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 text-label-sm text-on-surface-variant">{label}</p>
        <p className="m-0 text-body-md font-medium text-on-surface">{value}</p>
      </div>
    </div>
  );
}

function SpotMapSection({ spot }: { spot: PublicSpot }) {
  const { t } = useTranslation('parking');
  return (
    <PremiumSection
      title={t("spotDetail.location")}
      icon="location_on"
      description={t("spotDetail.locationDesc")}
    >
      <div className="overflow-hidden rounded-3xl shadow-deep ring-1 ring-outline-variant/20">
        <SpotMap
          latitude={spot.latitude}
          longitude={spot.longitude}
          ariaLabel={t('spotDetail.mapAria', {
            address: spot.addressText ?? `${spot.latitude}, ${spot.longitude}`,
          })}
        />
      </div>
    </PremiumSection>
  );
}

/** Shared select/textarea field styling (matches the Input primitive). */
const FIELD_CLASSES =
  'w-full rounded-lg border-0 bg-surface px-md py-sm text-body-md text-on-surface shadow-sm ' +
  'ring-1 ring-outline-variant/40 transition-shadow focus:outline-none focus:ring-2 focus:ring-primary';

/**
 * moderation-service stores at most 1000 characters of a report description; a longer one is
 * refused with a misleading conflict, so the field stops there.
 */
const REPORT_DESCRIPTION_MAX = 1000;

/** Statuses where verify/claim can no longer succeed — actions are disabled. */
const TERMINAL_STATUSES: ReadonlyArray<PublicSpot['status']> = [
  'FILLED',
  'EXPIRED',
  'REJECTED',
  'REVIEW_FAILED',
];

/**
 * Whether the viewer shared this spot. Its answer says so (`viewerOwnsSpot`); an older server does
 * not, and then the owner-only read of the spot does (`/parking/my-spots/{id}`, which does not depend
 * on the capped list). Null while that read runs. After a failed read, false: the server refuses an
 * owner anyway, so a failing read never takes the actions from everybody else.
 */
function useViewerOwnsSpot(spot: PublicSpot): boolean | null {
  const stated = spot.viewerOwnsSpot ?? null;
  const ownSpot = useOwnSpotQuery(stated === null ? spot.id : '');
  if (stated !== null) return stated;
  return ownSpot.isPending ? null : ownSpot.data === true;
}

/** A refused action usually means the spot changed under the user: reload it so the page tells the truth. */
function useRefreshAfterRefusal(spotId: string) {
  const queryClient = useQueryClient();
  return (error: unknown) => {
    if (isParkioApiError(error) && (error.status === 404 || error.status === 409)) {
      void queryClient.invalidateQueries({ queryKey: parkingKeys.spot(spotId) });
    }
  };
}

/** The report form's state and its request. */
function useSpotReport(spotId: string) {
  const { t } = useTranslation('parking');
  const form = useForm<ReportSpotFormValues>({
    resolver: zodResolver(reportSpotFormSchema),
    defaultValues: { description: '' },
  });
  const mutation = useReportSpotMutation(spotId);
  const refreshAfterRefusal = useRefreshAfterRefusal(spotId);
  const onSubmit = form.handleSubmit((values) => {
    mutation.mutate(values, {
      onSuccess: () => {
        form.reset();
        showSuccess(t('spotDetail.reportSubmitted'));
      },
      onError: (error) => {
        refreshAfterRefusal(error);
        showError(mapParkingReportError(error as ParkioApiError) ?? t('spotDetail.reportError'));
      },
    });
  });
  return { form, mutation, onSubmit };
}

type SpotReport = ReturnType<typeof useSpotReport>;

const LINK_BUTTON_CLASSES =
  'inline-flex items-center justify-center gap-xs rounded-full bg-primary px-lg py-sm text-label-md font-semibold ' +
  'text-on-primary no-underline shadow-sm transition-colors hover:bg-primary-container focus:outline-none ' +
  'focus-visible:ring-4 focus-visible:ring-primary/30';

/**
 * What the driver who took this spot sees instead of the forms: their parking record, while it runs
 * or after it ended (`parkingSessionId` is set only in that driver's answer).
 */
function ClaimedByViewer({ spot }: { spot: PublicSpot }) {
  const { t } = useTranslation(['parking', 'map', 'common']);
  // Read afresh: "no record" may have been read on the map, before the claim.
  const active = useActiveParkingSessionQuery({ refetchOnMount: 'always' });
  const now = useNowTicker(true, REMAINING_TICK_MS);
  const running = active.data?.id === spot.parkingSessionId;
  const undoTime = running
    ? claimUndoTime(active.data?.claimUndoableUntil ?? spot.claimUndoableUntil, now)
    : null;

  return (
    <div className="mt-lg flex flex-col items-start gap-sm rounded-2xl bg-surface-container-low p-md">
      <p className="m-0 flex items-center gap-xs text-body-md font-semibold text-on-surface">
        <Icon name="local_parking" className="text-[18px] leading-none text-primary" />
        {t('spotDetail.claimedTitle')}
      </p>
      {running ? (
        <>
          <p className="m-0 text-body-md text-on-surface-variant">{t('spotDetail.claimedBody')}</p>
          {undoTime ? (
            <p className="m-0 text-body-md text-on-surface-variant">
              {t('map:parkingSession.cancel.undoUntil', { time: undoTime })}
            </p>
          ) : null}
          <Link to="/map" className={LINK_BUTTON_CLASSES}>
            {t('spotDetail.openActiveSession')}
          </Link>
        </>
      ) : active.isPending || !active.isFetchedAfterMount ? (
        <div role="status" aria-label={t('common:actions.loading')} className="w-full">
          <SkeletonBlock className="h-10 w-full" rounded="xl" />
        </div>
      ) : active.isError ? (
        <FriendlyApiErrorMessage
          error={active.error}
          mapper={() => t('spotDetail.claimedRecordFailed')}
          fallback={t('spotDetail.claimedRecordFailed')}
          onRetry={active.refetch}
          retrying={active.isFetching}
        />
      ) : (
        <>
          <p className="m-0 text-body-md text-on-surface-variant">{t('spotDetail.claimedEnded')}</p>
          <Link to="/profile?section=parking-history" className={LINK_BUTTON_CLASSES}>
            {t('spotDetail.openHistory')}
          </Link>
        </>
      )}
    </div>
  );
}

/**
 * Premium sticky action card — verify, claim, and report grouped in one raised surface.
 * Owner restrictions stay backend-enforced (OWNER_CANNOT_VERIFY / OWNER_CANNOT_CLAIM); the owner is
 * told why instead of offered verify and claim (#810).
 */
function PremiumActionCard({ spot, report }: { spot: PublicSpot; report: SpotReport }) {
  const { t } = useTranslation(['parking', 'common']);
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  const isOwnSpot = useViewerOwnsSpot(spot);
  // Only the driver whose record took the spot gets the record's id.
  const claimedByViewer = isOwnSpot !== true && Boolean(spot.parkingSessionId);
  const [claimed, setClaimed] = useState(false);
  // Claiming flips the spot to FILLED for *every* user and can't be undone, so we
  // gate it behind an explicit in-place confirmation rather than a single tap.
  const [confirmingClaim, setConfirmingClaim] = useState(false);
  const claimPromptId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const claimButtonRef = useRef<HTMLButtonElement>(null);
  const cancelClaimRef = useRef<HTMLButtonElement>(null);
  // A double click must not send the irreversible claim twice before the pending state renders.
  const claimInFlight = useRef(false);
  const refreshAfterRefusal = useRefreshAfterRefusal(spot.id);

  const {
    register: registerVerify,
    handleSubmit: handleVerifySubmit,
    reset: resetVerify,
    formState: { errors: verifyErrors },
  } = useForm<VerifySpotFormValues>({ resolver: zodResolver(verifySpotSchema) });

  const verifyMutation = useVerifySpotMutation(spot.id);
  const claimMutation = useClaimSpotMutation(spot.id);

  const pending =
    verifyMutation.isPending || claimMutation.isPending || report.mutation.isPending;
  const terminal = TERMINAL_STATUSES.includes(spot.status);
  const disabled = pending || terminal;

  const onVerify = handleVerifySubmit((values) => {
    verifyMutation.mutate(values, {
      onSuccess: () => {
        resetVerify();
        showSuccess(t('spotDetail.verifySubmitted'));
      },
      onError: (error) => {
        refreshAfterRefusal(error);
        showError(mapParkingActionError(error as ParkioApiError) ?? t('spotDetail.verifyError'));
      },
    });
  });

  const onClaim = () => {
    if (claimInFlight.current) return;
    claimInFlight.current = true;
    claimMutation.mutate(undefined, {
      onSettled: () => {
        claimInFlight.current = false;
      },
      onSuccess: () => {
        setClaimed(true);
        setConfirmingClaim(false);
        // The question and its button are gone for good: the keyboard stays on this card.
        headingRef.current?.focus();
        showSuccess(t('spotDetail.claimSuccess'));
      },
      onError: (error) => {
        setConfirmingClaim(false);
        if (isActiveParkingSessionConflict(error)) {
          void refetchActiveParkingSession(queryClient, sdk)
            .catch(() => undefined);
          showInfo(t('spotDetail.claimAlreadyActive'));
          return;
        }
        refreshAfterRefusal(error);
        showError(mapParkingActionError(error as ParkioApiError) ?? t('spotDetail.claimError'));
      },
    });
  };

  return (
    <Surface level="raised" className="rounded-3xl p-lg shadow-deep">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="m-0 flex items-center gap-sm text-title-lg text-on-surface focus:outline-none"
      >
        <Icon name="bolt" className="text-primary" />
        {t('spotDetail.actions')}
      </h2>
      <p className="m-0 mt-xs text-body-md text-on-surface-variant">
        {t('spotDetail.actionsHint')}
      </p>

      {terminal && !claimedByViewer ? (
        <p className="m-0 mt-md rounded-2xl bg-surface-container-low px-md py-sm text-body-md text-on-surface-variant">
          {t('spotDetail.terminalStatus', {
            status: spotDisplayStatusLabel(spot.status, spot.rejection, t),
          })}
        </p>
      ) : null}

      {claimedByViewer ? (
        <ClaimedByViewer spot={spot} />
      ) : isOwnSpot === null ? (
        <div role="status" aria-label={t('common:actions.loading')} className="mt-lg">
          {/* About the height of the verify, claim and report forms that usually replace it. */}
          <SkeletonBlock className="h-[35rem] w-full" rounded="xl" />
        </div>
      ) : isOwnSpot ? (
        <div className="mt-lg flex gap-sm rounded-2xl bg-surface-container-low px-md py-sm">
          <Icon name="info" className="text-primary" />
          <div className="min-w-0">
            <p className="m-0 text-body-md font-semibold text-on-surface">
              {t('spotDetail.ownSpotTitle')}
            </p>
            <p className="m-0 mt-xs text-body-md text-on-surface-variant">
              {t('spotDetail.ownSpotBody')}
            </p>
            <LateRejectionNote spot={spot} />
          </div>
        </div>
      ) : (
        <>
          {/* Verify availability */}
          <form onSubmit={onVerify} className="mt-lg">
            <fieldset disabled={disabled} className="m-0 flex flex-col gap-sm border-0 p-0">
              <h3 className="m-0 text-body-md font-semibold text-on-surface">{t('spotDetail.verify')}</h3>
              <label className="flex flex-col gap-xs text-label-sm font-medium text-on-surface-variant">
                {t('spotDetail.verifyObserve')}
                <select
                  defaultValue=""
                  className={FIELD_CLASSES}
                  aria-invalid={verifyErrors.result ? true : undefined}
                  aria-describedby={verifyErrors.result ? 'verify-effect verify-error' : 'verify-effect'}
                  {...registerVerify('result')}
                >
                  <option value="">{t('spotDetail.select')}</option>
                  {VERIFICATION_RESULTS.map((result) => (
                    <option key={result} value={result}>
                      {enumLabel(result, t, ['verificationResult'])}
                    </option>
                  ))}
                </select>
              </label>
              {verifyErrors.result ? (
                <p id="verify-error" className="m-0 text-label-sm text-error">
                  {t('spotDetail.selectResult')}
                </p>
              ) : null}
              <p id="verify-effect" className="m-0 text-label-sm text-on-surface-variant">
                {t(spot.status === 'SUSPICIOUS' ? 'spotDetail.reportEffectWarned' : 'spotDetail.reportEffect')}
              </p>
              <Button type="submit" disabled={disabled} className="w-full">
    {verifyMutation.isPending ? t('spotDetail.submitting') : t('spotDetail.submitVerification')}
              </Button>
            </fieldset>
          </form>
          {verifyMutation.isError ? (
            <div className="mt-sm">
              <FriendlyApiErrorMessage error={verifyMutation.error} mapper={mapParkingActionError} />
            </div>
          ) : null}
          {verifyMutation.isSuccess ? (
            <p className="m-0 mt-sm flex items-center gap-xs text-body-md font-medium text-secondary">
              <Icon name="check_circle" className="text-[16px] leading-none" />
              {t('spotDetail.verifyThanks')}
            </p>
          ) : null}

          {/* Claim as filled */}
          <div className="mt-lg flex flex-col gap-sm border-t border-outline-variant/30 pt-lg">
            <h3 className="m-0 text-body-md font-semibold text-on-surface">{t('spotDetail.claim')}</h3>
            <p className="m-0 text-label-sm text-on-surface-variant">
              {t('spotDetail.claimHint')}
            </p>
            {claimed ? (
              <p className="m-0 flex items-center gap-xs text-body-md font-medium text-secondary">
                <Icon name="check_circle" className="text-[16px] leading-none" />
                {t('spotDetail.claimConfirmed')}
              </p>
            ) : confirmingClaim ? (
              // Explicit confirmation for an irreversible, everyone-visible change.
              <InlineConfirmPanel
                className="flex flex-col gap-sm rounded-2xl bg-surface-container-low p-md"
                labelledBy={claimPromptId}
                onDismiss={() => setConfirmingClaim(false)}
                dismissDisabled={claimMutation.isPending}
                initialFocusRef={cancelClaimRef}
                returnFocusRef={claimButtonRef}
              >
                <p
                  id={claimPromptId}
                  className="m-0 flex items-start gap-xs text-label-sm font-medium text-on-surface"
                >
                  <Icon name="warning" className="text-[16px] leading-none text-tertiary" />
                  {t('spotDetail.claimConfirmPrompt')}
                </p>
                <div className="flex gap-sm">
                  <Button
                    variant="secondary"
                    onClick={onClaim}
                    disabled={disabled}
                    className="flex-1"
                  >
    {claimMutation.isPending ? t('spotDetail.claiming') : t('spotDetail.claimConfirmYes')}
                  </Button>
                  <Button
                    ref={cancelClaimRef}
                    variant="ghost"
                    onClick={() => setConfirmingClaim(false)}
                    disabled={claimMutation.isPending}
                    className="flex-1"
                  >
                    {t('actions.cancel', { ns: 'common' })}
                  </Button>
                </div>
              </InlineConfirmPanel>
            ) : (
              <Button
                ref={claimButtonRef}
                variant="secondary"
                onClick={() => setConfirmingClaim(true)}
                disabled={disabled}
                className="w-full"
              >
                {t('spotDetail.claimThisSpot')}
              </Button>
            )}
            {claimMutation.isError ? (
              <FriendlyApiErrorMessage error={claimMutation.error} mapper={mapParkingActionError} />
            ) : null}
            {isActiveParkingSessionConflict(claimMutation.error) ? (
              <Link to="/map" className="text-label-md font-semibold text-primary">
                {t('spotDetail.openActiveSession')}
              </Link>
            ) : null}
          </div>
        </>
      )}

      {/* Report issue — not on the user's own spot */}
      {isOwnSpot === false ? <ReportForm report={report} ended={terminal} /> : null}
    </Surface>
  );
}

/** The report form of a spot that ended while the page was open; not for its owner. */
function EndedSpotReport({ spot, report }: { spot: PublicSpot; report: SpotReport }) {
  return useViewerOwnsSpot(spot) === false ? <ReportForm report={report} ended /> : null;
}

/** `ended`: the spot is over, and a report is still taken for a day (D-P6). */
function ReportForm({ report, ended }: { report: SpotReport; ended: boolean }) {
  const { t } = useTranslation(['parking', 'validation']);
  const {
    form: {
      control,
      register,
      formState: { errors },
    },
    mutation,
    onSubmit,
  } = report;
  const description = useWatch({ control, name: 'description' });

  return (
    <>
      <form onSubmit={onSubmit} className="mt-lg border-t border-outline-variant/30 pt-lg">
        <fieldset disabled={mutation.isPending} className="m-0 flex flex-col gap-sm border-0 p-0">
          <h3 className="m-0 text-body-md font-semibold text-on-surface">{t('spotDetail.report')}</h3>
          <p className="m-0 text-label-sm text-on-surface-variant">
            {t(ended ? 'spotDetail.reportEndedHint' : 'spotDetail.reportHint')}
          </p>
          <label className="flex flex-col gap-xs text-label-sm font-medium text-on-surface-variant">
            {t('spotDetail.reportWhatWrong')}
            <select
              defaultValue=""
              className={FIELD_CLASSES}
              aria-invalid={errors.reason ? true : undefined}
              aria-describedby={errors.reason ? 'report-reason-error' : undefined}
              {...register('reason')}
            >
              <option value="">{t('spotDetail.selectReason')}</option>
              {MODERATION_REASONS.map((reason) => (
                <option key={reason} value={reason}>
                  {enumLabel(reason, t, ['reportReason'])}
                </option>
              ))}
            </select>
          </label>
          {errors.reason ? (
            <p id="report-reason-error" className="m-0 text-label-sm text-error">
              {/* In the app language, never the schema's English text. Importing fieldErrorMessage here
                  regrouped shared chunks so that on-demand modules folded into the start-up files. */}
              {t('spotDetail.selectReason')}
            </p>
          ) : null}

          <label className="flex flex-col gap-xs text-label-sm font-medium text-on-surface-variant">
            {t('spotDetail.detailsOptional')}
            <textarea
              rows={3}
              maxLength={REPORT_DESCRIPTION_MAX}
              aria-describedby="report-description-count"
              className={cn(FIELD_CLASSES, 'font-sans')}
              {...register('description')}
            />
          </label>
          <p id="report-description-count" className="m-0 text-right text-label-sm text-on-surface-variant">
            {t('spotDetail.reportDescriptionCount', {
              count: (description ?? '').length,
              max: REPORT_DESCRIPTION_MAX,
            })}
          </p>
          {errors.description ? (
            <p className="m-0 text-label-sm text-error">
              {t('validation:field.textMax', {
                label: t('spotDetail.detailsOptional'),
                max: REPORT_DESCRIPTION_MAX,
              })}
            </p>
          ) : null}

          <Button
            type="submit"
            variant="destructive-soft"
            disabled={mutation.isPending}
            className="w-full"
          >
            {mutation.isPending ? t('spotDetail.reporting') : t('spotDetail.reportThisSpot')}
          </Button>
        </fieldset>
      </form>
      {mutation.isError ? (
        <div className="mt-sm">
          <FriendlyApiErrorMessage error={mutation.error} mapper={mapParkingReportError} />
        </div>
      ) : null}
      {mutation.isSuccess ? (
        <p className="m-0 mt-sm text-body-md font-medium text-secondary">
          {t('spotDetail.reportThanks')}{' '}
          <Link to="/reports" className="text-primary">
            {t('spotDetail.viewMyReports')}
          </Link>
        </p>
      ) : null}
    </>
  );
}
