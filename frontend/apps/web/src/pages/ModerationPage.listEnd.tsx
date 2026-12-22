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
  return (
    <>
      {query.isError ? (
        <div className="mt-sm">
          <RetryableErrorAlert
            error={query.error}
            mapper={mapper}
            onRetry={query.isFetchNextPageError ? loadOlder : query.refetch}
            retrying={query.isFetching}
          />
        </div>
      ) : null}
      {/* It stays next to a failed read, and is aria-disabled instead of disabled: the keyboard is on it, and
          a focused button that goes away or becomes disabled drops the focus. */}
      {query.hasNextPage ? (
        <Button
          variant="ghost"
          className="mt-sm self-start aria-disabled:opacity-60"
          aria-disabled={query.isFetchingNextPage}
          onClick={() => void loadOlder()}
        >
          {t('reports.older')}
        </Button>
      ) : null}
    </>
  );
}
