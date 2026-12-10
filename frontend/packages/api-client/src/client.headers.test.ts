import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './client';
import { CORRELATION_HEADER } from './correlation';
import { AccountNotActiveError, NotFoundError, ServerError } from './errors';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';

const server = setupServer();
let headers: Headers | null = null;

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
  headers = null;
});
afterAll(() => server.close());

function capture(method: 'get' | 'post' | 'delete', path: string, answer: () => Response = () => HttpResponse.json({})) {
  server.use(
    http[method](`${BASE}${path}`, ({ request }) => {
      headers = request.headers;
      return answer();
    }),
  );
}

function client(token?: string, defaultHeaders?: Record<string, string>) {
  const storage = new MemoryTokenStorage();
  if (token) storage.setTokens({ accessToken: token });
  return createApiClient({ baseURL: BASE, tokenStorage: storage, defaultHeaders });
}

function inBrowser() {
  vi.stubGlobal('document', {});
}

describe('request headers', () => {
  it('sends no Content-Type on a request without a body', async () => {
    capture('get', '/ping');
    await client().get('/ping');
    expect(headers?.get('content-type')).toBeNull();

    capture('delete', '/ping');
    await client('session-token-1').delete('/ping');
    expect(headers?.get('content-type')).toBeNull();
  });

  it('keeps the JSON Content-Type on a request with a body', async () => {
    capture('post', '/ping');
    await client().post('/ping', { a: 1 });
    expect(headers?.get('content-type')).toMatch(/^application\/json/);
  });

  it('in a browser, leaves the correlation id off an anonymous read, so it needs no preflight', async () => {
    inBrowser();
    capture('get', '/parking/spots/nearby');
    await client().get('/parking/spots/nearby');
    expect(headers?.get(CORRELATION_HEADER)).toBeNull();
    expect(headers?.get('content-type')).toBeNull();
  });

  it('in a browser, still sends it on a request that is preflighted anyway', async () => {
    inBrowser();
    capture('get', '/auth/me');
    await client('session-token-1').get('/auth/me');
    expect(headers?.get(CORRELATION_HEADER)).toMatch(/^[0-9a-f-]{36}$/);

    capture('post', '/ping');
    await client().post('/ping', { a: 1 });
    expect(headers?.get(CORRELATION_HEADER)).toMatch(/^[0-9a-f-]{36}$/);

    capture('get', '/ping');
    await client(undefined, { 'X-Parkio-Client': 'mobile' }).get('/ping');
    expect(headers?.get(CORRELATION_HEADER)).toMatch(/^[0-9a-f-]{36}$/);

    capture('delete', '/ping');
    await client().delete('/ping');
    expect(headers?.get(CORRELATION_HEADER)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('outside a browser (the native app), sends it on every request', async () => {
    capture('get', '/parking/spots/nearby');
    await client().get('/parking/spots/nearby');
    expect(headers?.get(CORRELATION_HEADER)).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('correlation id of an error', () => {
  const minted = 'f2b7c9d0-1a2b-4c3d-8e4f-5a6b7c8d9e0f';

  it("takes the body's traceId when there is one", async () => {
    capture('get', '/missing', () =>
      HttpResponse.json(
        { code: 'SPOT_NOT_FOUND', message: 'x', traceId: 'trace-body', timestamp: '2026-12-10T10:00:00Z' },
        { status: 404, headers: { [CORRELATION_HEADER]: minted } },
      ),
    );
    const error = await client().get('/missing').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error).toMatchObject({ traceId: 'trace-body', correlationId: 'trace-body' });
  });

  it('takes the gateway response header when the body has none', async () => {
    inBrowser();
    capture('get', '/missing', () =>
      HttpResponse.json(
        { code: 'SPOT_NOT_FOUND', message: 'x', traceId: '', timestamp: '2026-12-10T10:00:00Z' },
        { status: 404, headers: { [CORRELATION_HEADER]: minted } },
      ),
    );
    const error = await client().get('/missing').catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'SPOT_NOT_FOUND', traceId: minted, correlationId: minted });
  });

  it('ignores a malformed header value', async () => {
    capture('get', '/broken', () =>
      HttpResponse.json(
        { code: 'INTERNAL_ERROR', message: 'x', traceId: '', timestamp: '2026-12-10T10:00:00Z' },
        { status: 500, headers: { [CORRELATION_HEADER]: 'not valid <id>' } },
      ),
    );
    const error = await client().get('/broken').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServerError);
    expect(error).toMatchObject({ traceId: '' });
  });

  it('maps a body without traceId to its own code once the header supplies one', async () => {
    // Before the header fallback such a body fell back to UNKNOWN_ERROR, so a 403 USER_NOT_ACTIVE
    // never reached onAccountNotActive.
    const onAccountNotActive = vi.fn();
    capture('get', '/me', () =>
      HttpResponse.json(
        { code: 'USER_NOT_ACTIVE', message: 'x', timestamp: '2026-12-10T10:00:00Z' },
        { status: 403, headers: { [CORRELATION_HEADER]: minted } },
      ),
    );
    const api = createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage(), onAccountNotActive });
    const error = await api.get('/me').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AccountNotActiveError);
    expect(error).toMatchObject({ code: 'USER_NOT_ACTIVE', traceId: minted });
    expect(onAccountNotActive).toHaveBeenCalledTimes(1);
  });
});
