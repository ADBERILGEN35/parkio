import { Card, MetricCard } from '@parkio/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';
import { ROUTE_IDS, getRoutePath } from '@/routing/route-manifest';
import type { ModerationSection } from '../ModerationPage.sections';
import { useWaitingWork, waitingText } from './waitingWorkQueries';

/** Each list under its own title on the moderation page. */
const LISTS: Record<ModerationSection, { titleKey: string; icon: string }> = {
  'spot-reviews': { titleKey: 'moderation:spotReviews.title', icon: 'rate_review' },
  cases: { titleKey: 'moderation:cases.title', icon: 'gavel' },
  appeals: { titleKey: 'moderation:appeals.title', icon: 'balance' },
};

/** What waits for a decision, with the way to it. */
export function WaitingWorkCard() {
  const { t } = useTranslation('admin');
  const lists = useWaitingWork();
  const failed = lists.filter((list) => list.failed);
  const failedText = failed.every(({ waiting }) => waiting)
    ? t('common.refreshFailed')
    : t('dashboard.waiting.failed');
  // The alert keeps its error until somebody asks again. The lists are read again every few minutes by themselves,
  // and with the trace number of each new error the alert would be read out each time.
  const [error, setError] = useState<unknown>(null);
  const shown = failed.length > 0 ? (error ?? failed.find(({ query }) => query.error)?.query.error ?? null) : null;
  if (shown !== error) setError(shown);
  const askAgain = async () => {
    await Promise.all(failed.map(({ query }) => query.refetch()));
    setError(null);
  };

  return (
    <Card title={t('dashboard.waiting.title')}>
      {failed.length > 0 ? (
        <div className="mb-md">
          <RetryableErrorAlert
            error={shown}
            mapper={() => failedText}
            fallback={failedText}
            onRetry={askAgain}
            // Only a press shows that the lists are read again: the alert waits for the promise of `onRetry`.
            retrying={false}
          />
        </div>
      ) : null}
      <ul className="m-0 grid list-none grid-cols-1 gap-md p-0 sm:grid-cols-2 lg:grid-cols-3">
        {lists.map(({ section, loading, waiting }) => (
          <li key={section}>
            <Link
              to={{ pathname: getRoutePath(ROUTE_IDS.ADMIN_MODERATION), hash: section }}
              className="block h-full rounded-xl no-underline transition-shadow hover:shadow-deep focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <MetricCard
                className="h-full"
                label={t(LISTS[section].titleKey)}
                icon={LISTS[section].icon}
                value={
                  waiting ? (
                    waitingText(waiting)
                  ) : (
                    <span className="text-body-md">
                      {loading ? t('common:actions.loading') : t('dashboard.waiting.unread')}
                    </span>
                  )
                }
              />
            </Link>
          </li>
        ))}
      </ul>
      {lists.some(({ waiting }) => waiting?.orMore) ? (
        <p className="mb-0 mt-md text-body-md text-on-surface-variant">{t('dashboard.waiting.orMore')}</p>
      ) : null}
    </Card>
  );
}

/** Everything that waits as one number, for the menu; nothing while it is being read or when nothing waits. */
export function WaitingWorkBadge() {
  const { t } = useTranslation('admin');
  const lists = useWaitingWork();
  if (lists.some(({ loading }) => loading)) return null;
  const known = lists.flatMap(({ waiting }) => waiting ?? []);
  const count = known.reduce((sum, waiting) => sum + waiting.count, 0);
  const orMore = known.length < lists.length || known.some((waiting) => waiting.orMore);
  // No number means that nothing waits. A 0 from before a failed refresh does not say that.
  if (count === 0 && !orMore && !lists.some(({ failed }) => failed)) return null;
  return (
    <>
      {' '}
      <span className="rounded-full bg-primary px-1.5 py-px text-label-sm text-on-primary">
        {count === 0 ? '?' : waitingText({ count, orMore })}{' '}
        <span className="sr-only">{t(count === 0 ? 'shell.waitingUnknown' : 'shell.waiting')}</span>
      </span>
    </>
  );
}
