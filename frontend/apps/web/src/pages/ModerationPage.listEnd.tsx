import { Button } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import type { ApiErrorMapper } from '@/components/FriendlyApiErrorMessage';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';
import type { useStaffPages } from './ModerationPage.paging';

/** Under a staff list: the way to older rows, and a failed read that left the list as it was. */
export function StaffListEnd({
  list: { query, loadOlder },
  mapper,
}: {
  list: Pick<ReturnType<typeof useStaffPages>, 'query' | 'loadOlder'>;
  mapper: ApiErrorMapper;
}) {
  const { t } = useTranslation('moderation');
  if (query.isError) {
    return (
      <div className="mt-sm">
        <RetryableErrorAlert
          error={query.error}
          mapper={mapper}
          onRetry={query.isFetchNextPageError ? loadOlder : query.refetch}
          retrying={query.isFetching}
        />
      </div>
    );
  }
  if (!query.hasNextPage) return null;
  return (
    // aria-disabled, not disabled: a focused button that becomes disabled drops focus.
    <Button
      variant="ghost"
      className="mt-sm self-start aria-disabled:opacity-60"
      aria-disabled={query.isFetchingNextPage}
      onClick={() => void loadOlder()}
    >
      {t('reports.older')}
    </Button>
  );
}
