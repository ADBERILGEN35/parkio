import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import { CancellationError, ContractValidationError } from './errors';
import { createNotificationsApi } from './notifications';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const UNREAD_COUNT = `${BASE}/notifications/me/unread-count`;
const server = setupServer();

function notificationsApi() {
  return createNotificationsApi(createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }));
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

/** The list: installed apps ask for it without parameters, the paged lists with them. */
describe('getMyNotifications', () => {
  const LIST = `${BASE}/notifications/me`;

  function recordQueries() {
    const queries: string[] = [];
    server.use(
      http.get(LIST, ({ request }) => {
        queries.push(new URL(request.url).search);
        return HttpResponse.json([]);
      }),
    );
    return queries;
  }

  it('sends no parameter unless asked to', async () => {
    const queries = recordQueries();

    await notificationsApi().getMyNotifications();
    await notificationsApi().getMyNotifications({ signal: new AbortController().signal });

    expect(queries).toEqual(['', '']);
  });

  it('asks for the page after a notification by its exact time and its id', async () => {
    const queries = recordQueries();

    // Microseconds: read as a Date they would be lost, and the notifications of that millisecond with them.
    const last = { createdAt: '2026-11-30T09:00:00.123456Z', id: 'n-50', title: 'not sent' };
    await notificationsApi().getMyNotifications({ limit: 51, before: last });

    expect(Object.fromEntries(new URLSearchParams(queries[0]))).toEqual({
      limit: '51',
      before: '2026-11-30T09:00:00.123456Z',
      beforeId: 'n-50',
    });
  });
});

/** The badges' count, which the backend counts in full, whatever pages a list has loaded. */
describe('getMyUnreadCount', () => {
  it('reads the count past 50 from GET /notifications/me/unread-count', async () => {
    const requests: string[] = [];
    server.use(
      http.get(UNREAD_COUNT, ({ request }) => {
        const url = new URL(request.url);
        requests.push(`${request.method} ${url.pathname}${url.search}`);
        return HttpResponse.json({ count: 120 });
      }),
    );

    await expect(notificationsApi().getMyUnreadCount()).resolves.toEqual({ count: 120 });
    expect(requests).toEqual(['GET /api/v1/notifications/me/unread-count']);
  });

  it.each([
    ['a negative count', { count: -1 }],
    ['a fraction', { count: 1.5 }],
    ['a numeric string', { count: '3' }],
    ['no count', {}],
  ])('rejects %s through ContractValidationError', async (_kind, body) => {
    server.use(http.get(UNREAD_COUNT, () => HttpResponse.json(body)));

    await expect(notificationsApi().getMyUnreadCount()).rejects.toBeInstanceOf(ContractValidationError);
  });

  it('forwards the AbortSignal and maps cancellation to CancellationError', async () => {
    let forwarded = false;
    server.use(
      http.get(UNREAD_COUNT, ({ request }) => {
        forwarded = request.signal instanceof AbortSignal;
        return HttpResponse.json({ count: 2 });
      }),
    );

    const live = new AbortController();
    await notificationsApi().getMyUnreadCount({ signal: live.signal });
    expect(forwarded).toBe(true);

    const aborted = new AbortController();
    aborted.abort();
    await expect(notificationsApi().getMyUnreadCount({ signal: aborted.signal })).rejects.toBeInstanceOf(
      CancellationError,
    );
  });
});

/** "Mark all read" in one request, for every unread notification, not only a page of the list. */
describe('markAllRead', () => {
  const READ_ALL = `${BASE}/notifications/me/read-all`;

  it('sends one PATCH /notifications/me/read-all and returns how many it marked', async () => {
    const requests: string[] = [];
    server.use(
      http.patch(READ_ALL, ({ request }) => {
        requests.push(`${request.method} ${new URL(request.url).pathname}`);
        return HttpResponse.json({ markedRead: 120 });
      }),
    );

    await expect(notificationsApi().markAllRead()).resolves.toEqual({ markedRead: 120 });
    expect(requests).toEqual(['PATCH /api/v1/notifications/me/read-all']);
  });

  it.each([
    ['a negative number', { markedRead: -1 }],
    ['the unread count instead', { count: 0 }],
  ])('rejects %s through ContractValidationError', async (_kind, body) => {
    server.use(http.patch(READ_ALL, () => HttpResponse.json(body)));

    await expect(notificationsApi().markAllRead()).rejects.toBeInstanceOf(ContractValidationError);
  });
});
