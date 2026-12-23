import { Card, LoadingState, MetricCard, PageShell } from '@parkio/ui';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { adminKeys } from '@/data/keys';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';
import { formatNumber } from '@/lib/format';
import { RefreshFailed } from './RefreshFailed';
import { isReadRefused } from './adminPageHelpers';

export function AdminSecurityPage() {
  const { adminApi } = useParkioSdk();
  const { t } = useTranslation('admin');
  const query = useQuery({
    queryKey: adminKeys.security(),
    queryFn: () => adminApi.getSecuritySummary(),
  });

  return (
    <PageShell title={t('security.title')}>
      <p className="mb-lg mt-0 text-body-md text-on-surface-variant">{t('security.subtitle')}</p>
      <Card title={t('security.snapshot')}>
        <RefreshFailed query={query} className="mb-md" />
        {query.isPending ? (
          <LoadingState label={t('common:actions.loading')} />
        ) : query.data === undefined || isReadRefused(query.error) ? (
          <RetryableErrorAlert error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
        ) : (
          <div className="grid grid-cols-1 gap-md sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              label={t('security.metrics.suspended')}
              value={formatNumber(query.data.suspendedUsers)}
              icon="block"
            />
            <MetricCard
              label={t('security.metrics.pendingVerification')}
              value={formatNumber(query.data.pendingVerificationUsers)}
              icon="mark_email_unread"
            />
            <MetricCard
              label={t('security.metrics.activeSessions')}
              value={formatNumber(query.data.activeSessionCount)}
              icon="login"
            />
            <MetricCard
              label={t('security.metrics.reuseDetected')}
              value={formatNumber(query.data.reuseDetectedSessionCount)}
              icon="warning"
            />
          </div>
        )}
      </Card>
    </PageShell>
  );
}
