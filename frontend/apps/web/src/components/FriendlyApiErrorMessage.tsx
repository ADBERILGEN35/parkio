import { Button, Icon } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import { ApiErrorAlert, type ApiErrorMapper } from './ApiErrorAlert';

export type { ApiErrorMapper };

export interface FriendlyApiErrorMessageProps {
  error: unknown;
  /** Optional friendly-wording mapper for expected, page-specific failures. */
  mapper?: ApiErrorMapper;
  /**
   * Message shown when the error is not a ParkioApiError (network/unknown). Defaults to the
   * localized `errors:common.generic`.
   */
  fallback?: string;
  /**
   * Asks again (for a query, its `refetch`). Without it a failed read stays failed until the user
   * leaves the page: give it wherever the failure is a read that can simply be repeated.
   */
  onRetry?: () => unknown;
  /** The retry is running (for a query, `isFetching`): the button waits. */
  retrying?: boolean;
}

/**
 * Single error renderer for the web app. For a ParkioApiError it shows the
 * mapped friendly message (or, when the mapper returns null, the shared error
 * catalogue's message for its code) together with the error code and traceId;
 * otherwise it shows `fallback`. With `onRetry` it offers "Try again" under the message (E2E-WE-41).
 */
export function FriendlyApiErrorMessage({
  error,
  mapper,
  fallback,
  onRetry,
  retrying = false,
}: FriendlyApiErrorMessageProps) {
  const { t } = useTranslation('common');
  if (!onRetry) return <ApiErrorAlert error={error} mapper={mapper} fallback={fallback} />;
  return (
    <div className="flex flex-col items-start gap-sm">
      <ApiErrorAlert error={error} mapper={mapper} fallback={fallback} />
      <Button type="button" variant="secondary" onClick={() => void onRetry()} disabled={retrying}>
        <Icon name="refresh" className="text-[16px] leading-none" />
        {t('actions.retry')}
      </Button>
    </div>
  );
}
