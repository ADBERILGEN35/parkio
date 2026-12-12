import type { Spot } from '@parkio/types';
import {
  Card,
  EmptyState,
  Icon,
  LoadingState,
  PageShell,
} from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { SpotResultCard } from '@/components/product/SpotResultCard';
import { useMySpotsQuery } from '@/data/hooks/useParkingQueries';
import { isKnownRejectionCode } from '@/lib/getRejectionPresentation';

export function MySpotsPage() {
  const { t } = useTranslation('parking');
  const query = useMySpotsQuery();

  return (
    <PageShell title={t('mySpots.title')}>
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
                <Icon name="add_a_photo" className="text-[16px] leading-none" />
                {t('mySpots.shareFirst')}
              </Link>
            }
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-sm p-0">
            {query.data.map((spot) => (
              <MySpotItem key={spot.id} spot={spot} />
            ))}
          </ul>
        )}
      </Card>
    </PageShell>
  );
}

function MySpotItem({ spot }: { spot: Spot }) {
  // A list item, so the surrounding <ul> keeps its list semantics (WCAG 1.3.1, CL-F30).
  return (
    <li>
      <SpotResultCard spot={spot} compact showOwnerMetrics note={<OutcomeNote spot={spot} />} />
    </li>
  );
}

/**
 * What became of a spot, in one line. Why it was not published, by the spot page's rules: a code
 * with a catalogue sentence gets it, any other code the neutral sentence, and without the decision
 * in the list a link to the spot page that shows it. An expired spot was published, which its
 * badge does not tell.
 */
function OutcomeNote({ spot }: { spot: Spot }) {
  const { t } = useTranslation('parking');
  const code = spot.rejection?.code;
  const text =
    spot.status === 'REVIEW_FAILED'
      ? t('spotDetail.reviewFailedBody')
      : spot.status === 'EXPIRED'
        ? t('mySpots.expiredNote')
        : spot.status !== 'REJECTED' || !spot.rejection
          ? null
          : t(isKnownRejectionCode(code) ? `rejection.codes.${code}` : 'rejection.codes.UNKNOWN');
  if (text) return <p className="m-0 mt-xs text-body-md text-on-surface-variant">{text}</p>;
  if (spot.status !== 'REJECTED') return null;
  return (
    <Link to={`/spots/${spot.id}`} className="mt-xs inline-block text-label-md font-semibold text-primary">
      {t('mySpots.seeReason')}
    </Link>
  );
}
