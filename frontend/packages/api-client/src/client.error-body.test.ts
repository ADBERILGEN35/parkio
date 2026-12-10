import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient, type ApiClientOptions } from './client';
import { AccountNotActiveError, ParkioApiError } from './errors';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const PATH = '/exports/report';
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function client(options: Partial<ApiClientOptions> = {}) {
  return createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage(), ...options });
}

/** The fetch adapter hands an answer to a file request over as a Blob, as a browser does. */
function failureOf(responseType: 'text' | 'blob', options: Partial<ApiClientOptions> = {}) {
  return client(options)
    .get(PATH, { responseType, adapter: 'fetch' })
    .then(
      () => null,
      (error: unknown) => error,
    );
}

const refusal = {
  code: 'EXPORT_TOO_LARGE',
  message: 'Narrow the range.',
  traceId: 'trace-export-1',
  timestamp: '2026-12-10T12:00:00Z',
};

describe('a JSON error answering a request for text or a file', () => {
  it.each(['text', 'blob'] as const)('keeps its code and trace id when the request asked for %s', async (responseType) => {
    server.use(http.get(`${BASE}${PATH}`, () => HttpResponse.json(refusal, { status: 409 })));

    const failure = await failureOf(responseType);

    expect(failure).toBeInstanceOf(ParkioApiError);
    expect(failure).toMatchObject({ status: 409, code: 'EXPORT_TOO_LARGE', traceId: 'trace-export-1' });
  });

  it('takes the trace id from X-Correlation-Id when the error body of a file request has none', async () => {
    const withoutTraceId = { code: refusal.code, message: refusal.message, timestamp: refusal.timestamp };
    server.use(
      http.get(`${BASE}${PATH}`, () =>
        HttpResponse.json(withoutTraceId, { status: 409, headers: { 'X-Correlation-Id': 'gateway-trace-7' } }),
      ),
    );

    await expect(failureOf('blob')).resolves.toMatchObject({ code: 'EXPORT_TOO_LARGE', traceId: 'gateway-trace-7' });
  });

  it('recognises a suspended account behind a file request and reports it', async () => {
    server.use(
      http.get(`${BASE}${PATH}`, () =>
        HttpResponse.json({ ...refusal, code: 'ACCOUNT_NOT_ACTIVE' }, { status: 403 }),
      ),
    );
    let notActive = 0;

    const failure = await failureOf('blob', {
      onAccountNotActive: () => {
        notActive += 1;
      },
    });

    expect(failure).toBeInstanceOf(AccountNotActiveError);
    expect(notActive).toBe(1);
  });

  it('maps a file request whose error body is not JSON by its status, as before', async () => {
    server.use(
      http.get(`${BASE}${PATH}`, () =>
        HttpResponse.text('upstream unavailable', { status: 502, headers: { 'Content-Type': 'text/plain' } }),
      ),
    );

    await expect(failureOf('blob')).resolves.toMatchObject({ status: 502, code: 'UNKNOWN_ERROR' });
  });
});
