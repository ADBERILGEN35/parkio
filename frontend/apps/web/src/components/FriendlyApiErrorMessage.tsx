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
}

/**
 * Single error renderer for the web app. For a ParkioApiError it shows the
 * mapped friendly message (or, when the mapper returns null, the shared error
 * catalogue's message for its code) together with the error code and traceId;
 * otherwise it shows `fallback`.
 */
export function FriendlyApiErrorMessage({ error, mapper, fallback }: FriendlyApiErrorMessageProps) {
  return <ApiErrorAlert error={error} mapper={mapper} fallback={fallback} />;
}
