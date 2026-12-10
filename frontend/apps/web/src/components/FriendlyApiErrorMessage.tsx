import { ApiErrorAlert, type ApiErrorMapper } from './ApiErrorAlert';
import { RetryableErrorAlert } from './RetryableErrorAlert';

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
  /** The retry is running (for a query, `isFetching`): the button waits (see RetryableErrorAlert). */
  retrying?: boolean;
}

/**
 * Single error renderer for the web app. For a ParkioApiError it shows the
 * mapped friendly message (or, when the mapper returns null, the shared error
 * catalogue's message for its code) together with the error code and traceId;
 * otherwise it shows `fallback`. With `onRetry` it is the RetryableErrorAlert, which offers "Try again"
 * under the message (E2E-WE-41).
 */
export function FriendlyApiErrorMessage({
  error,
  mapper,
  fallback,
  onRetry,
  retrying = false,
}: FriendlyApiErrorMessageProps) {
  if (!onRetry) return <ApiErrorAlert error={error} mapper={mapper} fallback={fallback} />;
  return (
    <RetryableErrorAlert error={error} mapper={mapper} fallback={fallback} onRetry={onRetry} retrying={retrying} />
  );
}
