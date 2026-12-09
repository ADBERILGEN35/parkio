import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import {
  ParkioApiError,
  RateLimitError,
  RETRY_AFTER_MAX_SECONDS,
  ServerError,
  deserializeParkioError,
  parseRetryAfterSeconds,
  serializeParkioError,
} from './errors';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const client = createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() });

function answer(status: number, code: string, headers: Record<string, string>) {
  server.use(
    http.get(`${BASE}/probe`, () =>
      HttpResponse.json(
        { code, message: 'Try later.', traceId: 'trace-1', timestamp: '2026-12-09T12:00:00Z' },
        { status, headers },
      ),
    ),
  );
}

async function failure(): Promise<ParkioApiError> {
  try {
    await client.get('/probe');
  } catch (error) {
    if (error instanceof ParkioApiError) return error;
    throw error;
  }
  throw new Error('request did not fail');
}

describe('Retry-After on API errors', () => {
  it('carries the seconds of a 429', async () => {
    answer(429, 'RATE_LIMITED', { 'Retry-After': '30' });
    const error = await failure();
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error.retryAfterSeconds).toBe(30);
    expect(error.retryAfterMs).toBe(30_000);
  });

  it('carries the seconds of a 503 given as an HTTP date', async () => {
    const at = new Date(Date.now() + 90_000).toUTCString();
    answer(503, 'SERVICE_UNAVAILABLE', { 'Retry-After': at });
    const error = await failure();
    expect(error).toBeInstanceOf(ServerError);
    // The date has whole-second precision, so the wait is 89 or 90 seconds.
    expect(error.retryAfterSeconds).toBeGreaterThanOrEqual(89);
    expect(error.retryAfterSeconds).toBeLessThanOrEqual(90);
  });

  it('is absent without the header or with an unreadable value', async () => {
    answer(429, 'RATE_LIMITED', {});
    expect((await failure()).retryAfterSeconds).toBeUndefined();
    answer(429, 'RATE_LIMITED', { 'Retry-After': 'soon' });
    expect((await failure()).retryAfterSeconds).toBeUndefined();
  });

  it('survives serialization', async () => {
    answer(429, 'RATE_LIMITED', { 'Retry-After': '12' });
    const restored = deserializeParkioError(serializeParkioError(await failure()));
    expect(restored).toBeInstanceOf(RateLimitError);
    expect((restored as RateLimitError).retryAfterSeconds).toBe(12);
  });
});

describe('parseRetryAfterSeconds', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');

  it('reads delta-seconds', () => {
    expect(parseRetryAfterSeconds('0', now)).toBe(0);
    expect(parseRetryAfterSeconds(' 120 ', now)).toBe(120);
  });

  it('reads an HTTP date relative to now and never goes below zero', () => {
    expect(parseRetryAfterSeconds('Wed, 09 Dec 2026 12:01:00 GMT', now)).toBe(60);
    expect(parseRetryAfterSeconds('Wed, 09 Dec 2026 11:00:00 GMT', now)).toBe(0);
  });

  it('caps the wait at one day', () => {
    expect(parseRetryAfterSeconds('999999999', now)).toBe(RETRY_AFTER_MAX_SECONDS);
    expect(parseRetryAfterSeconds('Fri, 01 Jan 2027 00:00:00 GMT', now)).toBe(
      RETRY_AFTER_MAX_SECONDS,
    );
  });

  it.each([undefined, null, 30, '', '-5', '1.5', '10:00', 'later'])(
    'is undefined for %s',
    (value) => {
      expect(parseRetryAfterSeconds(value, now)).toBeUndefined();
    },
  );
});
