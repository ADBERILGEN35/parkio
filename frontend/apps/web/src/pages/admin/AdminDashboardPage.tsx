import { useQuery } from '@tanstack/react-query';
import { Card, LoadingState, MetricCard, PageShell } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { adminKeys, analyticsKeys } from '@/data/keys';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';
import { formatNumber } from '@/lib/format';
import { RefreshFailed } from './RefreshFailed';
import { WaitingWorkCard } from './WaitingWork';
import { isReadRefused } from './adminPageHelpers';

export function AdminDashboardPage() {
  const { adminApi, analyticsApi } = useParkioSdk();
  const { t } = useTranslation('admin');
  const dashboard = useQuery({
    queryKey: adminKeys.dashboard(),
    queryFn: () => adminApi.getDashboard(),
  });
  const overview = useQuery({
    queryKey: analyticsKeys.overview(),
    queryFn: () => analyticsApi.getAnalyticsOverview(),
    retry: false,
  });

  return (
    <PageShell title={t('dashboard.title')}>
      <p className="mb-lg mt-0 text-body-md text-on-surface-variant">{t('dashboard.subtitle')}</p>
      <div className="flex flex-col gap-lg">
        <WaitingWorkCard />

        <Card title={t('dashboard.accounts')}>
          <RefreshFailed query={dashboard} className="mb-md" />
          {dashboard.isPending ? (
            <LoadingState label={t('common:actions.loading')} />
          ) : dashboard.data === undefined || isReadRefused(dashboard.error) ? (
            <RetryableErrorAlert
              error={dashboard.error}
              onRetry={dashboard.refetch}
              retrying={dashboard.isFetching}
            />
          ) : (
            <div className="grid grid-cols-1 gap-md sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              <MetricCard
                label={t('dashboard.metrics.totalUsers')}
                value={formatNumber(dashboard.data.totalUsers)}
                icon="group"
              />
              <MetricCard
                label={t('dashboard.metrics.verified')}
                value={formatNumber(dashboard.data.verifiedUsers)}
                icon="verified"
              />
              <MetricCard
                label={t('dashboard.metrics.unverified')}
                value={formatNumber(dashboard.data.unverifiedUsers)}
                icon="mark_email_unread"
              />
              <MetricCard
                label={t('dashboard.metrics.activeSessions')}
                value={formatNumber(dashboard.data.activeSessionCount)}
                icon="login"
              />
              <MetricCard
                label={t('dashboard.metrics.registeredToday')}
                value={formatNumber(dashboard.data.registrationsToday)}
                icon="person_add"
              />
              <MetricCard
                label={t('dashboard.metrics.last7Days')}
                value={formatNumber(dashboard.data.registrationsLast7Days)}
                icon="calendar_month"
              />
              <MetricCard
                label={t('dashboard.metrics.last30Days')}
                value={formatNumber(dashboard.data.registrationsLast30Days)}
                icon="date_range"
              />
              <MetricCard
                label={t('dashboard.metrics.verificationRate')}
                value={formatNumber(dashboard.data.verificationConversionRate, {
                  style: 'percent',
                  maximumFractionDigits: 0,
                })}
                icon="percent"
              />
            </div>
          )}
          {dashboard.isSuccess ? (
            <p className="mb-0 mt-md text-body-md text-on-surface-variant">
              {t('dashboard.verificationCountsNote')}
            </p>
          ) : null}
        </Card>

        <Card title={t('dashboard.platformActivity')}>
          <RefreshFailed query={overview} className="mb-md" />
          {overview.isPending ? (
            <LoadingState label={t('common:actions.loading')} />
          ) : overview.data === undefined || isReadRefused(overview.error) ? (
            <p className="m-0 text-body-md text-on-surface-variant">{t('dashboard.analyticsUnavailable')}</p>
          ) : (
            <div className="grid grid-cols-1 gap-md sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              <MetricCard
                label={t('dashboard.metrics.spotsCreated')}
                value={formatNumber(overview.data.totalParkingCreated)}
                icon="add_location_alt"
              />
              <MetricCard
                label={t('dashboard.metrics.verified')}
                value={formatNumber(overview.data.totalParkingVerified)}
                icon="verified"
              />
              <MetricCard
                label={t('dashboard.metrics.claims')}
                value={formatNumber(overview.data.totalParkingClaimed)}
                icon="how_to_reg"
              />
              <MetricCard
                label={t('dashboard.metrics.rejected')}
                value={formatNumber(overview.data.totalParkingRejected)}
                icon="cancel"
              />
              <MetricCard
                label={t('dashboard.metrics.pointsEarned')}
                value={formatNumber(overview.data.totalPointsEarned)}
                icon="stars"
              />
              <MetricCard
                label={t('dashboard.metrics.notifications')}
                value={formatNumber(overview.data.totalNotificationsCreated)}
                icon="notifications"
              />
            </div>
          )}
        </Card>
      </div>
    </PageShell>
  );
}
