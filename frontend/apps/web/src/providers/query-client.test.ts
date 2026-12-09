import {
  CancellationError,
  ForbiddenError,
  NetworkError,
  RateLimitError,
  UnauthorizedError,
  ValidationError,
} from '@parkio/api-client';
import { MutationObserver, onlineManager } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createWebQueryClient,
  shouldRetryQuery,
  WEB_QUERY_CLIENT_POLICY,
} from './query-client';

function errorBody(code: string) {
  return {
    code,
    message: code,
    traceId: 'trace-query-client',
    timestamp: '2026-07-23T10:00:00Z',
  };
}

describe('createWebQueryClient policy', () => {
  it('exposes documented global defaults', () => {
    expect(WEB_QUERY_CLIENT_POLICY.queries.staleTime).toBe(30_000);
    expect(WEB_QUERY_CLIENT_POLICY.queries.gcTime).toBe(300_000);
    expect(WEB_QUERY_CLIENT_POLICY.mutations.retry).toBe(0);
    expect(WEB_QUERY_CLIENT_POLICY.mutations.networkMode).toBe('always');
  });

  it('creates a client that is stable across repeated calls (no singleton)', () => {
    const a = createWebQueryClient();
    const b = createWebQueryClient();
    expect(a).not.toBe(b);
  });

  it('does not retry authentication, authorization, or validation failures', () => {
    expect(shouldRetryQuery(0, new UnauthorizedError(errorBody('INVALID_TOKEN')))).toBe(false);
    expect(shouldRetryQuery(0, new ForbiddenError(errorBody('FORBIDDEN')))).toBe(false);
    expect(shouldRetryQuery(0, new ValidationError(400, errorBody('VALIDATION_FAILED')))).toBe(
      false,
    );
  });

  it('does not retry cancelled requests', () => {
    expect(shouldRetryQuery(0, new CancellationError())).toBe(false);
  });

  it('retries rate-limit failures a limited number of times', () => {
    const error = new RateLimitError(errorBody('RATE_LIMITED'));
    expect(shouldRetryQuery(0, error)).toBe(true);
    expect(shouldRetryQuery(1, error)).toBe(true);
    expect(shouldRetryQuery(2, error)).toBe(false);
  });
});

// TanStack's default held an offline mutation and sent it when the connection came back.
describe('a mutation started while offline', () => {
  afterEach(() => {
    onlineManager.setOnline(true);
  });

  /** A request the browser refuses to send, as it does without a connection. */
  function startOfflineMutation() {
    onlineManager.setOnline(false);
    const client = createWebQueryClient();
    const send = vi.fn().mockRejectedValue(new NetworkError());
    const onError = vi.fn();
    const observer = new MutationObserver(client, { mutationFn: send, onError });
    observer.mutate(undefined).catch(() => undefined);
    return { client, send, onError, observer };
  }

  it('fails at once, so the screen that started it shows its error', async () => {
    const { send, onError, observer } = startOfflineMutation();

    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));

    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(NetworkError);
    expect(send).toHaveBeenCalledTimes(1);
    expect(observer.getCurrentResult()).toMatchObject({ status: 'error', isPaused: false });
  });

  it('is not sent when the connection returns', async () => {
    const { client, send, onError } = startOfflineMutation();
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));

    onlineManager.setOnline(true);
    await client.resumePausedMutations();

    expect(send).toHaveBeenCalledTimes(1);
  });
});
