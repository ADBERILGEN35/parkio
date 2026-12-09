import type { ParkioApiError } from '@parkio/api-client';

interface HeaderBag {
  get?: (name: string) => unknown;
  [name: string]: unknown;
}

function headerValue(headers: HeaderBag | undefined): unknown {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') {
    const value = headers.get('retry-after');
    if (value != null) return value;
  }
  return headers['retry-after'] ?? headers['Retry-After'];
}

/** A longer wait is not believed (a wrong clock or header); the caller then says no time. */
const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

/**
 * How long the server asked to wait before the same request can succeed, from the error itself
 * or the `Retry-After` header of the answer behind it (seconds or an HTTP date); null when it
 * did not say or asked for more than a day.
 */
export function retryAfterMs(error: ParkioApiError, nowMs: number = Date.now()): number | null {
  const waitMs = readRetryAfterMs(error, nowMs);
  return waitMs !== null && waitMs <= MAX_RETRY_AFTER_MS ? waitMs : null;
}

function readRetryAfterMs(error: ParkioApiError, nowMs: number): number | null {
  if (error.retryAfterMs !== undefined) return error.retryAfterMs;
  const cause = error.cause as { response?: { headers?: HeaderBag } } | undefined;
  const raw = headerValue(cause?.response?.headers);
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = String(raw).trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.max(0, at - nowMs);
}
