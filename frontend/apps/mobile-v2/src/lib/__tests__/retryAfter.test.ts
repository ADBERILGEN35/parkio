import { RateLimitError, toParkioError } from '@parkio/api-client';
import { retryAfterMs } from '../retryAfter';

const body = { code: 'MEDIA_QUOTA_EXCEEDED', message: 'limit', traceId: 'trace-test', timestamp: '2026-12-09T10:00:00Z' };

describe('retryAfterMs', () => {
  it('reads seconds from the answer header', () => {
    const error = new RateLimitError(body, { cause: { response: { headers: { 'retry-after': '120' } } } });
    expect(retryAfterMs(error)).toBe(120_000);
  });

  it('reads an HTTP date and a header object with get()', () => {
    const now = Date.parse('2026-12-09T10:00:00Z');
    const headers = { get: (name: string) => (name === 'retry-after' ? 'Wed, 09 Dec 2026 11:00:00 GMT' : undefined) };
    const error = new RateLimitError(body, { cause: { response: { headers } } });
    expect(retryAfterMs(error, now)).toBe(3_600_000);
  });

  it('is null when the server did not say', () => {
    expect(retryAfterMs(new RateLimitError(body))).toBeNull();
    const error = new RateLimitError(body, { cause: { response: { headers: { 'retry-after': 'soon' } } } });
    expect(retryAfterMs(error)).toBeNull();
  });

  it('ignores a wait the api-client capped at a day, since the server may have asked for more', () => {
    // What the api-client makes of a `Retry-After` of ten days: its one-day cap.
    const capped = toParkioError(429, body, { retryAfterMs: 24 * 3_600_000 });
    expect(retryAfterMs(capped as RateLimitError)).toBeNull();
    const hour = toParkioError(429, body, { retryAfterMs: 3_600_000 });
    expect(retryAfterMs(hour as RateLimitError)).toBe(3_600_000);
    // The boundary: one second under a day is still a time to name.
    const almostDay = toParkioError(429, body, { retryAfterMs: 24 * 3_600_000 - 1000 });
    expect(retryAfterMs(almostDay as RateLimitError)).toBe(24 * 3_600_000 - 1000);
  });

  it('ignores a wait longer than a day', () => {
    const error = new RateLimitError(body, { cause: { response: { headers: { 'retry-after': String(25 * 3600) } } } });
    expect(retryAfterMs(error)).toBeNull();
    const day = new RateLimitError(body, { cause: { response: { headers: { 'retry-after': String(24 * 3600) } } } });
    expect(retryAfterMs(day)).toBe(24 * 3_600_000);
  });
});
