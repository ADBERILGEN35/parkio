import {
  NetworkError,
  RateLimitError,
  TimeoutError,
  UnauthorizedError,
  UnknownSdkError,
} from '@parkio/api-client';
import { describe, expect, it } from 'vitest';
import { apiErrorBody } from '@/test/server';
import { detachedError } from './detachedError';

// What the transport error behind an SDK error carries: the request, with its body and headers.
const request = { config: { data: '{"email":"a@b.c","password":"pw"}', headers: { Authorization: 'Bearer t' } } };

describe('detachedError', () => {
  it('keeps what a page says about a refusal and drops the request behind it', () => {
    const original = new RateLimitError(apiErrorBody('RATE_LIMITED', 'Too many attempts.'), {
      cause: request,
      retryAfterMs: 30_000,
    });

    const copy = detachedError(original);

    expect(copy).toBeInstanceOf(RateLimitError);
    expect(copy).toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many attempts.',
      traceId: 'trace-test',
      retryAfterMs: 30_000,
    });
    expect(copy.cause).toBeUndefined();
  });

  it('keeps the class the status and code give', () => {
    const copy = detachedError(new UnauthorizedError(apiErrorBody('INVALID_CREDENTIALS', 'Invalid.'), { cause: request }));

    expect(copy).toBeInstanceOf(UnauthorizedError);
    expect(copy).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    expect(copy.cause).toBeUndefined();
  });

  it('keeps a failure without an answer as that failure', () => {
    const network = detachedError(new NetworkError('Network request failed.', { cause: request }));
    const timeout = detachedError(new TimeoutError('Request timed out.', { cause: request, timeoutMs: 15_000 }));

    expect(network).toBeInstanceOf(NetworkError);
    expect(network.cause).toBeUndefined();
    expect(timeout).toBeInstanceOf(TimeoutError);
    expect(timeout).toMatchObject({ timeoutMs: 15_000 });
    expect(timeout.cause).toBeUndefined();
  });

  it('says anything else as an unexpected failure', () => {
    const copy = detachedError(Object.assign(new Error('boom'), { cause: request }));

    expect(copy).toBeInstanceOf(UnknownSdkError);
    expect(copy.cause).toBeUndefined();
  });
});
