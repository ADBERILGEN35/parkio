import { Button, Icon } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import { FriendlyApiErrorMessage, type ApiErrorMapper } from '@/components/FriendlyApiErrorMessage';

/**
 * A failed staff read, with a way to ask again: a failed list otherwise stays failed until a
 * filter changes or the page is reloaded.
 */
export function StaffQueryError({
  error,
  mapper,
  onRetry,
  retrying,
}: {
  error: unknown;
  mapper?: ApiErrorMapper;
  onRetry: () => unknown;
  retrying: boolean;
}) {
  const { t } = useTranslation('common');
  return (
    <div className="flex flex-col items-start gap-sm">
      <FriendlyApiErrorMessage error={error} mapper={mapper} />
      <Button type="button" variant="secondary" onClick={() => void onRetry()} disabled={retrying}>
        <Icon name="refresh" className="text-[16px] leading-none" />
        {t('actions.retry')}
      </Button>
    </div>
  );
}
