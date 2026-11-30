import {
  NetworkError,
  NotFoundError,
  RateLimitError,
  ServerError,
  TimeoutError,
  ValidationError,
} from '@parkio/api-client';
import { discoveryFailureKind, discoveryLoadState } from '../discoveryQueryState';

const body = (code: string) => ({
  code,
  message: code,
  traceId: 'trace-test',
  timestamp: '2026-11-30T10:00:00Z',
});

/** #683: loading, error, rate-limit and offline must never read as "nothing found". */
describe('discoveryFailureKind', () => {
  it('tells rate limits, missing items, unreachable servers and other failures apart', () => {
    expect(discoveryFailureKind(new RateLimitError(body('RATE_LIMITED')))).toBe('rate_limited');
    expect(discoveryFailureKind(new NotFoundError(body('SPOT_NOT_FOUND')))).toBe('not_found');
    expect(discoveryFailureKind(new NetworkError())).toBe('offline');
    expect(discoveryFailureKind(new ServerError(503, body('SERVICE_UNAVAILABLE')))).toBe('error');
    expect(discoveryFailureKind(new TimeoutError())).toBe('error');
    expect(discoveryFailureKind(new Error('boom'))).toBe('error');
  });

  it('treats an id the client refused as an invalid link', () => {
    expect(
      discoveryFailureKind(new ValidationError(400, body('INVALID_PATH_ID'))),
    ).toBe('invalid_link');
    expect(discoveryFailureKind(new ValidationError(400, body('VALIDATION_FAILED')))).toBe('error');
  });
});

describe('discoveryLoadState', () => {
  const query = (overrides: Partial<Parameters<typeof discoveryLoadState>[0]>) => ({
    data: undefined,
    isError: false,
    error: null,
    fetchStatus: 'idle' as const,
    ...overrides,
  });

  it('is ready once there is data, even when a later refetch failed', () => {
    expect(discoveryLoadState(query({ data: [] }))).toBe('ready');
    expect(discoveryLoadState(query({ data: [], isError: true, error: new NetworkError() }))).toBe(
      'ready',
    );
  });

  it('is loading while the first request runs', () => {
    expect(discoveryLoadState(query({ fetchStatus: 'fetching' }))).toBe('loading');
  });

  it('is offline while the query waits for a connection', () => {
    expect(discoveryLoadState(query({ fetchStatus: 'paused' }))).toBe('offline');
  });

  it('classifies a first-load failure', () => {
    expect(
      discoveryLoadState(query({ isError: true, error: new RateLimitError(body('RATE_LIMITED')) })),
    ).toBe('rate_limited');
    expect(
      discoveryLoadState(query({ isError: true, error: new ServerError(500, body('INTERNAL')) })),
    ).toBe('error');
  });
});
