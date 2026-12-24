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
 * Refusals that are part of using a spot or sharing one: the page's sentence says all there is to know.
 * Named by code, as some mappers also guess at others by their status alone.
 */
const EXPECTED_REFUSALS: ReadonlySet<string> = new Set([
  'SPOT_NOT_FOUND',
  'SPOT_EXPIRED',
  'SPOT_NOT_CLAIMABLE',
  'SPOT_NOT_VERIFIABLE',
  'SPOT_NOT_WITHDRAWABLE',
  'CLAIM_LIMIT_REACHED',
  'ALREADY_VERIFIED',
  'OWNER_CANNOT_CLAIM',
  'OWNER_CANNOT_VERIFY',
  'ACTIVE_PARKING_SESSION_EXISTS',
  'IDEMPOTENCY_REQUEST_IN_PROGRESS',
  'DUPLICATE_REPORT',
  'SPOT_REPORT_WINDOW_CLOSED',
  'DUPLICATE_MEDIA',
  'PROGRESSIVE_IMAGE_TOO_LARGE',
  'MEDIA_QUOTA_EXCEEDED',
]);

/**
 * Single error renderer for the web app. An expected refusal that the page's mapper has a sentence for
 * is only that sentence: there is nothing to report to support. For any other ParkioApiError it shows
 * the shared error catalogue's message for its code (or the mapper's) together with the error code and
 * traceId; otherwise it shows `fallback`. With `onRetry` it is the RetryableErrorAlert, which offers
 * "Try again" under the message (E2E-WE-41).
 */
export function FriendlyApiErrorMessage({
  error,
  mapper,
  fallback,
  onRetry,
  retrying = false,
}: FriendlyApiErrorMessageProps) {
  if (!onRetry) {
    const expected = isParkioApiError(error) && EXPECTED_REFUSALS.has(error.code) ? mapper?.(error) : null;
    if (expected) return <ErrorMessage message={expected} />;
    return <ApiErrorAlert error={error} mapper={mapper} fallback={fallback} />;
  }
  return (
    <RetryableErrorAlert error={error} mapper={mapper} fallback={fallback} onRetry={onRetry} retrying={retrying} />
  );
}
