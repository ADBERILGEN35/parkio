import type { ParkingStatus, Spot } from '@parkio/types';
import {
  Card,
  EmptyState,
  Icon,
  LoadingState,
  PageShell,
} from '@parkio/ui';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { RefreshFailedNotice } from '@/components/map/RefreshFailedNotice';
import { RejectionFollowUp } from '@/components/product/RejectionFollowUp';
import { SpotResultCard } from '@/components/product/SpotResultCard';
import { WithdrawSpot } from '@/components/product/WithdrawSpot';
import { useMySpotsQuery } from '@/data/hooks/useParkingQueries';
import { isWithdrawn } from '@/data/parking/spotWithdrawal';
import '@/i18n/onDemandTexts';
import { isListedSpot } from '@/lib/communityWarning';
import { isKnownRejectionCode } from '@/lib/getRejectionPresentation';
import { useDiscoveryClock } from '@/lib/useDiscoveryClock';

export function MySpotsPage() {
  const { t } = useTranslation('parking');
  const query = useMySpotsQuery();
  // An unchanged answer draws nothing again: the clock keeps the remaining time and the age moving.
  const nowMs = useDiscoveryClock();

  return (
    <PageShell title={t('mySpots.title')}>
      {query.isError && query.data ? (
        <RefreshFailedNotice
          testId="refresh-failed"
          message={t('spotDetail.refreshFailed')}
          retryLabel={t('map:discovery.refreshRetry')}
          onRetry={() => void query.refetch()}
          className="mb-md"
        />
      ) : null}
      <Card title={t('mySpots.cardTitle')}>
        {query.isPending ? (
          <LoadingState label={t('common:actions.loading')} />
        ) : query.data === undefined ? (
          // The list is polled: a failed refresh keeps the cards already shown.
          <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
        ) : query.data.length === 0 ? (
          <EmptyState
            icon="local_parking"
            title={t('mySpots.emptyTitle')}
            description={t('mySpots.emptyDescription')}
            action={
              <Link
                to="/upload"
                className="inline-flex items-center gap-xs rounded-full bg-primary px-lg py-sm text-label-md text-on-primary no-underline shadow-sm transition-all duration-std hover:bg-primary/90"
              >
                <Icon name="add_a_photo" className="text-[1rem] leading-none" />
                {t('mySpots.shareFirst')}
              </Link>
            }
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-sm p-0">
            {query.data.map((spot) => (
              <MySpotItem key={spot.id} spot={spot} nowMs={nowMs} />
            ))}
          </ul>
        )}
      </Card>
    </PageShell>
  );
}

function MySpotItem({ spot, nowMs }: { spot: Spot; nowMs: number }) {
  const { t } = useTranslation('parking');
  // A list item, so the surrounding <ul> keeps its list semantics (WCAG 1.3.1, CL-F30).
  return (
    <li>
      <SpotResultCard
        spot={spot}
        compact
        showOwnerMetrics
        nowMs={nowMs}
        statusLabel={isWithdrawn(spot) ? t('onDemand:withdraw.state') : undefined}
        note={<OutcomeNote spot={spot} />}
      />
    </li>
  );
}

/** What each status means for the driver who shared the spot. A rejection has its reason instead. */
const STATUS_NOTES: Record<Exclude<ParkingStatus, 'REJECTED'>, string> = {
  PENDING_VALIDATION: 'mySpots.pendingValidationNote',
  PENDING_REVIEW: 'mySpots.pendingReviewNote',
  ACTIVE: 'mySpots.activeNote',
  VERIFIED: 'mySpots.verifiedNote',
  SUSPICIOUS: 'mySpots.suspiciousNote',
  FILLED: 'mySpots.filledNote',
  EXPIRED: 'mySpots.expiredNote',
  REVIEW_FAILED: 'spotDetail.reviewFailedBody',
};

/**
 * What became of a spot, in one line, and what the driver can do next. Why it was not published, by
 * the spot page's rules: a code with a catalogue sentence gets it, any other code the neutral
 * sentence, and without the decision in the list a link to the spot page that shows it.
 */
function OutcomeNote({ spot }: { spot: Spot }) {
  const { t } = useTranslation(['parking', 'map']);
  const actionsRef = useRef<HTMLDivElement>(null);
  const code = spot.rejection?.code;
  // An older server does not say it; the status note then covers both cases.
  const leftTheMap = spot.status === 'SUSPICIOUS' && !isListedSpot(spot);
  const address = spot.addressText ?? `${spot.latitude}, ${spot.longitude}`;
  const note = isWithdrawn(spot)
    ? 'onDemand:withdraw.ownNote'
    : spot.status !== 'REJECTED'
      ? leftTheMap
        ? 'mySpots.suspiciousRemovedNote'
        : STATUS_NOTES[spot.status]
      : spot.rejection
        ? `rejection.codes.${isKnownRejectionCode(code) ? code : 'UNKNOWN'}`
        : null;
  const action =
    note === null
      ? { to: `/spots/${spot.id}`, label: t('mySpots.seeReason') }
      : spot.status === 'ACTIVE' || spot.status === 'VERIFIED'
        ? {
            to: `/map?lat=${spot.latitude}&lng=${spot.longitude}&spot=${spot.id}`,
            label: t('map:preview.showOnMap'),
            name: t('map:preview.showOnMapAria', { address }),
          }
        : spot.status === 'REVIEW_FAILED'
          ? { to: '/upload', label: t('mySpots.createCta') }
          : null;
  return (
    <>
      {note ? <p className="m-0 mt-xs text-body-md text-on-surface-variant">{t(note)}</p> : null}
      <RejectionFollowUp spot={spot} />
      <div ref={actionsRef} className="flex flex-wrap items-center gap-x-md">
        {action ? (
          <Link
            to={action.to}
            aria-label={action.name}
            className="inline-block py-1.5 text-label-md font-semibold text-primary"
          >
            {action.label}
          </Link>
        ) : null}
        <WithdrawSpot
          spot={spot}
          address={address}
          className="mb-xs mt-xs"
          // The first link of the item is the address of its spot.
          focusAfter={() => actionsRef.current?.closest('li')?.querySelector('a')}
        />
      </div>
    </>
  );
}
