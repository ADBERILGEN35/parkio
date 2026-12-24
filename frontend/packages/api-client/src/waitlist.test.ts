import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import { AccountNotActiveError, UserStatusUnavailableError, ValidationError } from './sdk-errors';
import { MemoryTokenStorage } from './token-storage';
import { WAITLIST_SOURCE, createWaitlistApi, isWaitlistRole } from './waitlist';

const BASE = 'http://api.test/api/v1';
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('waitlist api', () => {
  it('accepts only the supported optional waitlist roles', () => {
    expect(isWaitlistRole('driver')).toBe(true);
    expect(isWaitlistRole('tester')).toBe(true);
    expect(isWaitlistRole('partner')).toBe(true);
    expect(isWaitlistRole('admin')).toBe(false);
  });

  it('posts the public waitlist contract', async () => {
    let seen: unknown;
    server.use(
      http.post(`${BASE}/waitlist`, async ({ request }) => {
        seen = await request.json();
        return HttpResponse.json({ status: 'accepted' }, { status: 202 });
      }),
    );
    const api = createWaitlistApi(createApiClient({
      baseURL: BASE,
      tokenStorage: new MemoryTokenStorage(),
    }));

    await expect(api.submit({
      email: 'driver@parkio.dev',
      city: 'Izmir',
      role: 'tester',
      consentTimestamp: '2026-07-08T00:00:00.000Z',
      source: WAITLIST_SOURCE,
    })).resolves.toEqual({ status: 'accepted' });
    expect(seen).toEqual({
      email: 'driver@parkio.dev',
      city: 'Izmir',
      role: 'tester',
      consentTimestamp: '2026-07-08T00:00:00.000Z',
      source: WAITLIST_SOURCE,
    });
  });

  it('loads admin summary and paginated list', async () => {
    server.use(
      http.get(`${BASE}/waitlist/admin/summary`, () =>
        HttpResponse.json({ pending: 1, confirmed: 2, withdrawn: 0, total: 3 }),
      ),
      http.get(`${BASE}/waitlist/admin`, ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('status')).toBe('CONFIRMED');
        return HttpResponse.json({
          content: [
            {
              id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
              email: 'confirmed@parkio.dev',
              status: 'CONFIRMED',
              locale: 'en',
              source: WAITLIST_SOURCE,
              createdAt: '2026-09-21T10:00:00Z',
              confirmedAt: '2026-09-21T10:05:00Z',
              withdrawnAt: null,
            },
          ],
          page: 0,
          size: 20,
          totalElements: 1,
          totalPages: 1,
        });
      }),
    );
    const api = createWaitlistApi(
      createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }),
    );
    await expect(api.adminSummary()).resolves.toEqual({
      pending: 1,
      confirmed: 2,
      withdrawn: 0,
      total: 3,
    });
    await expect(api.adminList({ status: 'CONFIRMED', page: 0, size: 20 })).resolves.toMatchObject({
      totalElements: 1,
      content: [{ email: 'confirmed@parkio.dev', status: 'CONFIRMED' }],
    });
  });

  it('downloads confirmed-only CSV export as text', async () => {
    server.use(
      http.get(`${BASE}/waitlist/export`, () =>
        HttpResponse.text('email,city,role,source,createdAt,consentTimestamp\n"a@b.c",,,,,\n', {
          headers: {
            'Content-Type': 'text/csv',
            'X-Parkio-Export-Truncated': 'false',
            'X-Parkio-Export-Matching-Rows': '1',
            'X-Parkio-Export-Row-Limit': '50000',
          },
        }),
      ),
    );
    const api = createWaitlistApi(
      createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }),
    );
    const result = await api.exportConfirmedCsv();
    expect(result.csv).toContain('email,city');
    expect(result.csv).toContain('a@b.c');
    expect(result).toMatchObject({ truncated: false, matchingRows: 1, rowLimit: 50000 });
  });

  it('filters the export by confirmation time and reports truncation', async () => {
    let query = '';
    server.use(
      http.get(`${BASE}/waitlist/export`, ({ request }) => {
        query = new URL(request.url).search;
        return HttpResponse.text('email\n', {
          headers: {
            'Content-Type': 'text/csv',
            'X-Parkio-Export-Truncated': 'true',
            'X-Parkio-Export-Matching-Rows': '61234',
            'X-Parkio-Export-Row-Limit': '50000',
          },
        });
      }),
    );
    const api = createWaitlistApi(
      createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }),
    );
    const result = await api.exportConfirmedCsv({
      confirmedFrom: '2026-09-01T00:00:00.000Z',
      confirmedTo: '2026-10-01T00:00:00.000Z',
    });
    expect(query).toBe('?confirmedFrom=2026-09-01T00%3A00%3A00.000Z&confirmedTo=2026-10-01T00%3A00%3A00.000Z');
    expect(result).toMatchObject({ truncated: true, matchingRows: 61234, rowLimit: 50000 });
  });

  it('sends the page language, so a Turkish export is separated by semicolons', async () => {
    const queries: string[] = [];
    server.use(
      http.get(`${BASE}/waitlist/export`, ({ request }) => {
        queries.push(new URL(request.url).search);
        return HttpResponse.text('email\n', { headers: { 'Content-Type': 'text/csv' } });
      }),
    );
    const api = createWaitlistApi(
      createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }),
    );

    await api.exportConfirmedCsv({ lang: 'tr' });
    await api.exportConfirmedCsv({ lang: 'tr-TR', confirmedTo: '2026-10-01T00:00:00.000Z' });
    await api.exportConfirmedCsv({ lang: '' });
    await api.exportConfirmedCsv();

    expect(queries).toEqual(['?lang=tr', '?confirmedTo=2026-10-01T00%3A00%3A00.000Z&lang=tr-TR', '', '']);
  });

  describe('a refused export keeps the server error', () => {
    const errorBody = (code: string) => ({
      code,
      message: 'refused',
      traceId: 'trace-1',
      timestamp: '2026-12-09T10:00:00Z',
    });

    it('recognises a suspended account and reports it', async () => {
      server.use(
        http.get(`${BASE}/waitlist/export`, () =>
          HttpResponse.json(errorBody('ACCOUNT_NOT_ACTIVE'), { status: 403 }),
        ),
      );
      let notActive = 0;
      const api = createWaitlistApi(
        createApiClient({
          baseURL: BASE,
          tokenStorage: new MemoryTokenStorage(),
          onAccountNotActive: () => {
            notActive += 1;
          },
        }),
      );

      const error = await api.exportConfirmedCsv().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(AccountNotActiveError);
      expect(error).toMatchObject({ status: 403, code: 'ACCOUNT_NOT_ACTIVE', traceId: 'trace-1' });
      expect(notActive).toBe(1);
    });

    it('keeps the code of a forbidden or temporarily unavailable answer', async () => {
      server.use(
        http.get(`${BASE}/waitlist/export`, () =>
          HttpResponse.json(errorBody('FORBIDDEN'), { status: 403 }),
        ),
      );
      const api = createWaitlistApi(
        createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }),
      );
      await expect(api.exportConfirmedCsv()).rejects.toMatchObject({ code: 'FORBIDDEN' });

      server.use(
        http.get(`${BASE}/waitlist/export`, () =>
          HttpResponse.json(errorBody('USER_STATUS_UNAVAILABLE'), { status: 503 }),
        ),
      );
      await expect(api.exportConfirmedCsv()).rejects.toBeInstanceOf(UserStatusUnavailableError);
    });

    it('falls back to the generic error for a body that is not an error envelope', async () => {
      server.use(
        http.get(`${BASE}/waitlist/export`, () => HttpResponse.text('upstream failed', { status: 502 })),
      );
      const api = createWaitlistApi(
        createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }),
      );
      await expect(api.exportConfirmedCsv()).rejects.toMatchObject({
        status: 502,
        code: 'UNKNOWN_ERROR',
      });
    });
  });

  describe('taking someone off the list (PG-20)', () => {
    const ENTRY_ID = '00000000-0000-4000-8000-000000000001';
    const ADDRESS = 'leaving.person@example.test';
    const api = createWaitlistApi(
      createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() }),
    );

    it('looks an address up in the body of the request, never in its URL', async () => {
      const entry = { id: ENTRY_ID, email: ADDRESS, fullName: null, status: 'PENDING' };
      let url = '';
      let body: unknown;
      server.use(
        http.post(`${BASE}/waitlist/admin/search`, async ({ request }) => {
          url = request.url;
          body = await request.json();
          return HttpResponse.json({ entry });
        }),
      );

      await expect(api.adminFindByAddress(ADDRESS)).resolves.toEqual(entry);

      expect(url).toBe(`${BASE}/waitlist/admin/search`);
      expect(body).toEqual({ email: ADDRESS });
    });

    it('gives null when nobody on the list has the address', async () => {
      server.use(http.post(`${BASE}/waitlist/admin/search`, () => HttpResponse.json({ entry: null })));

      await expect(api.adminFindByAddress(ADDRESS)).resolves.toBeNull();
    });

    it('takes an entry off by its id and says when it had left before', async () => {
      let answers = 0;
      server.use(
        http.post(`${BASE}/waitlist/admin/${ENTRY_ID}/withdraw`, () => {
          answers += 1;
          return answers === 1
            ? HttpResponse.json({ status: 'withdrawn' })
            : HttpResponse.json(
                {
                  code: 'WAITLIST_ENTRY_ALREADY_WITHDRAWN',
                  message: 'refused',
                  traceId: 'trace-1',
                  timestamp: '2026-12-24T10:00:00Z',
                },
                { status: 409 },
              );
        }),
      );

      await expect(api.adminWithdraw(ENTRY_ID)).resolves.toEqual({ status: 'withdrawn' });
      await expect(api.adminWithdraw(ENTRY_ID)).rejects.toMatchObject({
        status: 409,
        code: 'WAITLIST_ENTRY_ALREADY_WITHDRAWN',
      });
    });

    it('sends nothing for an id that is not one', async () => {
      await expect(api.adminWithdraw('../../users')).rejects.toBeInstanceOf(ValidationError);
    });
  });
});
