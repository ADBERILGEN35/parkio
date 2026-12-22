import { isParkioApiError } from '@parkio/api-client';
import { ApiErrorAlert, type ApiErrorMapper } from './ApiErrorAlert';
import { ErrorMessage } from './ErrorMessage';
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
 * Whether the server refused what the user asked for. A 401 did not get that far: the session, or the
 * server's own set-up, was not accepted, which support may have to look into.
 */
function isRefusal(status: number): boolean {
  return status >= 400 && status < 500 && status !== 401;
}

/**
 * Single error renderer for the web app. A refusal the page expects, one its mapper has a sentence
 * for, is only that sentence: there is nothing to report to support. For any other ParkioApiError it
 * shows the shared error catalogue's message for its code (or the mapper's) together with the error
 * code and traceId; otherwise it shows `fallback`. With `onRetry` it is the RetryableErrorAlert, which
 * offers "Try again" under the message (E2E-WE-41).
 */
export function FriendlyApiErrorMessage({
  error,
  mapper,
  fallback,
  onRetry,
  retrying = false,
}: FriendlyApiErrorMessageProps) {
  if (!onRetry) {
    const expected = isParkioApiError(error) && isRefusal(error.status) ? mapper?.(error) : null;
    if (expected) return <ErrorMessage message={expected} />;
    return <ApiErrorAlert error={error} mapper={mapper} fallback={fallback} />;
  }
  return (
    <RetryableErrorAlert error={error} mapper={mapper} fallback={fallback} onRetry={onRetry} retrying={retrying} />
  );
}
