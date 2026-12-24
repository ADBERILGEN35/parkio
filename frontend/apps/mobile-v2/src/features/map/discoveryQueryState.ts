import type { FetchStatus } from '@tanstack/react-query';
import type { TranslationKey } from '@/i18n/translations';
import {
  NetworkError,
  NotFoundError,
  RateLimitError,
  ValidationError,
  isParkioApiError,
} from '@parkio/api-client';

/**
 * Why a discovery read has nothing to show (#683). Loading, errors, rate limits and being
 * offline each get their own copy and a retry; only a successful empty answer may say
 * "nothing found".
 */
export type DiscoveryFailureKind = 'offline' | 'rate_limited' | 'not_found' | 'invalid_link' | 'error';

export type DiscoveryLoadState = 'loading' | 'ready' | DiscoveryFailureKind;

export function discoveryFailureKind(error: unknown): DiscoveryFailureKind {
  if (error instanceof RateLimitError || (isParkioApiError(error) && error.status === 429)) {
    return 'rate_limited';
  }
  if (error instanceof NotFoundError || (isParkioApiError(error) && error.status === 404)) {
    return 'not_found';
  }
  // The client refused an id that is not a UUID before sending it (api-client `withUuidPathId`).
  if (error instanceof ValidationError && error.code === 'INVALID_PATH_ID') {
    return 'invalid_link';
  }
  // Only a missing response is offline. A response without an API error body (Caddy's empty 502
  // while the gateway is down) came from the server, so the device is online (#683 review).
  if (error instanceof NetworkError) {
    return 'offline';
  }
  return 'error';
}

/** What went wrong; null while a read is under way or has its answer. */
export function failureOf(state: DiscoveryLoadState): DiscoveryFailureKind | null {
  return state === 'loading' || state === 'ready' ? null : state;
}

/** These come from the connection or the visitor's pace, not from one read, and say so in one sentence. */
export function isCommonFailure(kind: DiscoveryFailureKind | null): boolean {
  return kind === 'offline' || kind === 'rate_limited';
}

/**
 * State of a discovery query that the screen renders. A query with data is `ready`: a later
 * failed refetch keeps that data and is reported separately. TanStack pauses a query while
 * the device is offline (`fetchStatus: 'paused'`), which would otherwise look like loading.
 */
export function discoveryLoadState(query: {
  data: unknown;
  isError: boolean;
  error: unknown;
  fetchStatus: FetchStatus;
  /** True while a new key shows the previous key's data (keepPreviousData). */
  isPlaceholderData?: boolean;
}): DiscoveryLoadState {
  if (query.data !== undefined && !query.isPlaceholderData) return 'ready';
  if (query.isError) return discoveryFailureKind(query.error);
  // A new area that waits for a connection shows the previous area's results (#683 review).
  if (query.fetchStatus === 'paused') return 'offline';
  if (query.data !== undefined) return 'ready';
  return 'loading';
}

/**
 * Copy for a failed read. Offline and rate limits read the same on every discovery surface;
 * other failures use the surface's own `fallback` ("… yüklenemedi").
 */
export function discoveryFailureCopyKey(
  kind: DiscoveryFailureKind,
  fallback: TranslationKey,
): TranslationKey {
  if (kind === 'offline') return 'map.state.offline';
  if (kind === 'rate_limited') return 'map.state.rateLimited';
  return fallback;
}
