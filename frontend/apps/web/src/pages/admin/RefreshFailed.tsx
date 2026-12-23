import { useTranslation } from 'react-i18next';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';
import { isReadRefused } from './adminPageHelpers';

interface StaffRead {
  data: unknown;
  error: unknown;
  isFetching: boolean;
  refetch: () => unknown;
}

/** Above data that stays on screen although reading it again failed; gone with the next read that works. */
export function RefreshFailed({ query, className }: { query: StaffRead; className?: string }) {
  const { t } = useTranslation('admin');
  if (!query.error || query.data === undefined || isReadRefused(query.error)) return null;
  const text = t('common.refreshFailed');
  return (
    <div className={className}>
      <RetryableErrorAlert
        error={query.error}
        mapper={() => text}
        fallback={text}
        onRetry={query.refetch}
        retrying={query.isFetching}
      />
    </div>
  );
}
