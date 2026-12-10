import axios, { type AxiosError, isAxiosError } from 'axios';
import type { CorrelationId } from './correlation';
import {
  CancellationError,
  NetworkError,
  TimeoutError,
  UnknownSdkError,
  parseRetryAfterSeconds,
  toParkioError,
} from './sdk-errors';

export * from './sdk-errors';

function isCanceledLike(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: string; name?: string };
  return (
    candidate.code === 'ERR_CANCELED' ||
    candidate.name === 'CanceledError' ||
    candidate.name === 'AbortError'
  );
}

/**
 * Axios-specific compatibility adapter for the existing client.
 * Maps cancel / timeout / offline failures onto the typed SDK hierarchy so
 * Query retry policy does not treat aborts as retryable 5xx.
 */
export function getAxiosParkioError(error: unknown) {
  if (axios.isCancel(error) || isCanceledLike(error)) {
    const message =
      error instanceof Error && error.message ? error.message : 'Request was cancelled.';
    return new CancellationError(message, { cause: error });
  }

  if (!isAxiosError(error)) {
    return new UnknownSdkError(
      error instanceof Error ? error.message : 'An unexpected error occurred.',
      { cause: error },
    );
  }

  const axiosError: AxiosError = error;

  if (axiosError.code === 'ECONNABORTED') {
    return new TimeoutError(axiosError.message || 'Request timed out.', {
      cause: axiosError,
      timeoutMs:
        typeof axiosError.config?.timeout === 'number' ? axiosError.config.timeout : undefined,
    });
  }

  if (!axiosError.response) {
    return new NetworkError(axiosError.message || 'Network request failed.', {
      cause: axiosError,
    });
  }

  const retryAfterSeconds = parseRetryAfterSeconds(
    headerValue(axiosError.response.headers, 'retry-after'),
  );
  const correlationId = correlationIdOf(headerValue(axiosError.response.headers, 'x-correlation-id'));
  return toParkioError(
    axiosError.response.status,
    withTraceId(errorBodyOf(axiosError.response.data), correlationId),
    {
      cause: axiosError,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterMs: retryAfterSeconds * 1000 }),
    },
  );
}

/** The gateway's accepted correlation id form (`CorrelationIdWebFilter`). */
const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

function correlationIdOf(value: unknown): CorrelationId | undefined {
  return typeof value === 'string' && CORRELATION_ID_PATTERN.test(value.trim())
    ? (value.trim() as CorrelationId)
    : undefined;
}

/**
 * A browser request may go without a correlation id: the gateway mints one, quotes it as the error
 * body's `traceId` and returns it in the `X-Correlation-Id` response header. An error body without
 * a `traceId` takes the header's, so every error screen still has an id to show.
 */
function withTraceId(body: unknown, correlationId: CorrelationId | undefined): unknown {
  if (correlationId === undefined || !body || typeof body !== 'object' || Array.isArray(body)) {
    return body;
  }
  const traceId = (body as { traceId?: unknown }).traceId;
  return typeof traceId === 'string' && traceId.length > 0 ? body : { ...body, traceId: correlationId };
}

/** One response header, case-insensitive, from axios headers or a plain record. */
function headerValue(headers: unknown, name: string): unknown {
  if (!headers || typeof headers !== 'object') return undefined;
  const get = (headers as { get?: unknown }).get;
  if (typeof get === 'function') {
    const value: unknown = get.call(headers, name);
    if (value !== undefined && value !== null) return value;
  }
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === name) return value;
  }
  return undefined;
}

/**
 * A request that asks for text (such as a CSV export) also receives its JSON error envelope as
 * text, so a string body is read as JSON when it is one.
 */
function errorBodyOf(data: unknown): unknown {
  if (typeof data !== 'string') return data;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
}
