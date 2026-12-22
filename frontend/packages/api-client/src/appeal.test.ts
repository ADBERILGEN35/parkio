import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAppealApi } from './appeal';
import { createApiClient, setRefreshHandler } from './client';
import { AccountNotActiveError, ConflictError, UnauthorizedError, ValidationError } from './errors';
import { createModerationApi } from './moderation';
import { createPasswordResetApi } from './password-reset';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const CASE_ID = '00000000-0000-4000-8000-000000000002';
const USER_ID = '00000000-0000-4000-8000-000000000003';
const APPEAL_TOKEN = 'appeal-token-1';
const SESSION_TOKEN = 'session-token-1';

const server = setupServer();
const seen: Array<{
  method: string;
  path: string;
  search: string;
  authorization: string | null;
  body: Promise<string>;
}> = [];

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  setRefreshHandler(null);
  seen.length = 0;
});
afterAll(() => server.close());

server.events.on('request:start', ({ request }) => {
  const url = new URL(request.url);
  seen.push({
    method: request.method,
    path: url.pathname,
    search: url.search,
    authorization: request.headers.get('authorization'),
    body: request.clone().text(),
  });
});

async function bodyOf(index: number): Promise<unknown> {
  return JSON.parse(await seen[index]!.body);
}

function apiError(code: string) {
  return { code, message: code, traceId: 'trace-1', timestamp: '2026-12-10T10:00:00Z' };
}

function setup() {
  const storage = new MemoryTokenStorage();
  const setTokens = vi.spyOn(storage, 'setTokens');
  const clearTokens = vi.spyOn(storage, 'clearTokens');
  const onAuthFailure = vi.fn();
  const onAccountNotActive = vi.fn();
  const refresh = vi.fn(async () => 'refreshed-token-1');
  setRefreshHandler(refresh);
  const client = createApiClient({ baseURL: BASE, tokenStorage: storage, onAuthFailure, onAccountNotActive });
  return { storage, setTokens, clearTokens, onAuthFailure, onAccountNotActive, refresh, client };
}

const appealSessionAnswer = {
  accessToken: APPEAL_TOKEN,
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2026-12-10T10:15:00Z',
  refreshTokenExpiresAt: null,
  user: { id: USER_ID, email: 'driver@example.test', status: 'SUSPENDED', roles: [] },
};

const caseAboutMe = {
  id: CASE_ID,
  reason: 'ABUSE_REPORT',
  resolutionAction: 'SUSPEND_USER',
  resolvedAt: '2026-12-09T10:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'USER',
  spotId: null,
  appealDeadline: '2027-01-08T10:00:00Z',
};

describe('appeal session', () => {
  it('opens the session with the password only, and stores nothing', async () => {
    const { storage, setTokens, client } = setup();
    storage.setTokens({ accessToken: SESSION_TOKEN });
    setTokens.mockClear();
    server.use(http.post(`${BASE}/auth/appeal-session`, () => HttpResponse.json(appealSessionAnswer)));

    const answer = await createAppealApi(client).startAppealSession({
      email: 'driver@example.test',
      password: 'Testtest-testtest-1A',
    });

    expect(answer.accessToken).toBe(APPEAL_TOKEN);
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/appeal-session', authorization: null });
    expect(await bodyOf(0)).toEqual({ email: 'driver@example.test', password: 'Testtest-testtest-1A' });
    expect(setTokens).not.toHaveBeenCalled();
    expect(storage.getAccessToken()).toBe(SESSION_TOKEN);
  });

  it('hands a refused password, an active account and a banned account to the caller only', async () => {
    const { refresh, onAuthFailure, onAccountNotActive, client } = setup();
    const appeal = createAppealApi(client);
    const credentials = { email: 'driver@example.test', password: 'wrong-password' };

    server.use(
      http.post(`${BASE}/auth/appeal-session`, () =>
        HttpResponse.json(apiError('INVALID_CREDENTIALS'), { status: 401 }),
      ),
    );
    await expect(appeal.startAppealSession(credentials)).rejects.toBeInstanceOf(UnauthorizedError);

    server.use(
      http.post(`${BASE}/auth/appeal-session`, () =>
        HttpResponse.json(apiError('ACCOUNT_NOT_SUSPENDED'), { status: 409 }),
      ),
    );
    await expect(appeal.startAppealSession(credentials)).rejects.toMatchObject({
      code: 'ACCOUNT_NOT_SUSPENDED',
    });

    server.use(
      http.post(`${BASE}/auth/appeal-session`, () =>
        HttpResponse.json(apiError('USER_NOT_ACTIVE'), { status: 403 }),
      ),
    );
    await expect(appeal.startAppealSession(credentials)).rejects.toBeInstanceOf(AccountNotActiveError);

    expect(refresh).not.toHaveBeenCalled();
    expect(onAuthFailure).not.toHaveBeenCalled();
    expect(onAccountNotActive).not.toHaveBeenCalled();
  });
});

describe('staff case and appeal lists', () => {
  it('asks for one page of a status, and for everything without a filter', async () => {
    const { client } = setup();
    const moderation = createModerationApi(client);
    server.use(
      http.get(`${BASE}/moderation/cases`, () => HttpResponse.json([])),
      http.get(`${BASE}/moderation/appeals`, () => HttpResponse.json([])),
    );

    await moderation.getModerationCases('OPEN', { page: 1, size: 50 });
    await moderation.getModerationCases();
    await moderation.getModerationAppeals({ status: 'REJECTED', page: 2, size: 50 });
    await moderation.getModerationAppeals();

    expect(seen.map((request) => request.path + request.search)).toEqual([
      '/api/v1/moderation/cases?status=OPEN&page=1&size=50',
      '/api/v1/moderation/cases',
      '/api/v1/moderation/appeals?status=REJECTED&page=2&size=50',
      '/api/v1/moderation/appeals',
    ]);
  });

  it('stops a list that is no longer wanted', async () => {
    const { client } = setup();
    const moderation = createModerationApi(client);
    const stopped = AbortSignal.abort();

    await expect(moderation.getModerationCases('OPEN', undefined, { signal: stopped })).rejects.toBeDefined();
    await expect(moderation.getModerationAppeals(undefined, { signal: stopped })).rejects.toBeDefined();
    expect(seen).toEqual([]);
  });
});

describe('decisions and appeals with the appeal token', () => {
  it('sends the appeal token for exactly that call, never the stored one, and stores nothing', async () => {
    const { storage, setTokens, clearTokens, client } = setup();
    storage.setTokens({ accessToken: SESSION_TOKEN });
    setTokens.mockClear();
    server.use(
      http.get(`${BASE}/moderation/cases/me`, () => HttpResponse.json([caseAboutMe])),
      http.post(`${BASE}/moderation/appeals`, () =>
        HttpResponse.json({
          id: USER_ID,
          appealUserId: USER_ID,
          caseId: CASE_ID,
          note: 'Bir yanlışlık var.',
          status: 'OPEN',
          resolverModeratorId: null,
          resolutionNote: null,
          createdAt: '2026-12-10T10:01:00Z',
          resolvedAt: null,
        }),
      ),
    );
    const appeal = createAppealApi(client);

    expect(await appeal.getCasesAboutMe(APPEAL_TOKEN)).toEqual([caseAboutMe]);
    const filed = await appeal.createAppeal(APPEAL_TOKEN, { caseId: CASE_ID, note: 'Bir yanlışlık var.' });
    // A normal call right after still carries the session's token.
    await createModerationApi(client).getCasesAboutMe();

    expect(filed.status).toBe('OPEN');
    expect(seen.map((r) => [r.method, r.path, r.authorization])).toEqual([
      ['GET', '/api/v1/moderation/cases/me', `Bearer ${APPEAL_TOKEN}`],
      ['POST', '/api/v1/moderation/appeals', `Bearer ${APPEAL_TOKEN}`],
      ['GET', '/api/v1/moderation/cases/me', `Bearer ${SESSION_TOKEN}`],
    ]);
    expect(await bodyOf(1)).toEqual({ caseId: CASE_ID, note: 'Bir yanlışlık var.' });
    expect(setTokens).not.toHaveBeenCalled();
    expect(clearTokens).not.toHaveBeenCalled();
    expect(storage.getAccessToken()).toBe(SESSION_TOKEN);
  });

  it('never refreshes or ends the session on a 401, and never restricts it on a 403', async () => {
    const { refresh, onAuthFailure, onAccountNotActive, setTokens, client } = setup();
    const appeal = createAppealApi(client);

    server.use(
      http.get(`${BASE}/moderation/cases/me`, () => HttpResponse.json(apiError('TOKEN_REVOKED'), { status: 401 })),
      http.post(`${BASE}/moderation/appeals`, () =>
        HttpResponse.json(apiError('ACCOUNT_NOT_ACTIVE'), { status: 403 }),
      ),
    );

    await expect(appeal.getCasesAboutMe(APPEAL_TOKEN)).rejects.toMatchObject({
      status: 401,
      code: 'TOKEN_REVOKED',
    });
    await expect(appeal.createAppeal(APPEAL_TOKEN, { caseId: CASE_ID })).rejects.toBeInstanceOf(
      AccountNotActiveError,
    );
    expect(seen).toHaveLength(2);

    expect(refresh).not.toHaveBeenCalled();
    expect(onAuthFailure).not.toHaveBeenCalled();
    expect(onAccountNotActive).not.toHaveBeenCalled();
    expect(setTokens).not.toHaveBeenCalled();
  });

  it('passes a closed appeal window through as the conflict it is', async () => {
    const { client } = setup();
    server.use(
      http.post(`${BASE}/moderation/appeals`, () =>
        HttpResponse.json(apiError('CASE_NOT_APPEALABLE'), { status: 409 }),
      ),
    );

    await expect(createAppealApi(client).createAppeal(APPEAL_TOKEN, { caseId: CASE_ID })).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it('leaves normal calls as they were: a 401 refreshes and retries, a 403 restricts the session', async () => {
    const { storage, refresh, onAccountNotActive, client } = setup();
    storage.setTokens({ accessToken: SESSION_TOKEN });
    let calls = 0;
    server.use(
      http.get(`${BASE}/moderation/cases/me`, () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json(apiError('INVALID_TOKEN'), { status: 401 })
          : HttpResponse.json([caseAboutMe]);
      }),
      http.post(`${BASE}/moderation/appeals`, () =>
        HttpResponse.json(apiError('ACCOUNT_NOT_ACTIVE'), { status: 403 }),
      ),
    );
    const moderation = createModerationApi(client);

    expect(await moderation.getCasesAboutMe()).toEqual([caseAboutMe]);
    await expect(moderation.createAppeal({ caseId: CASE_ID })).rejects.toBeInstanceOf(AccountNotActiveError);

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(storage.getAccessToken()).toBe('refreshed-token-1');
    expect(onAccountNotActive).toHaveBeenCalledTimes(1);
  });
});

describe('reset-link check', () => {
  it('posts the token in the body and resolves on 204', async () => {
    const { client } = setup();
    server.use(http.post(`${BASE}/auth/reset-password/check`, () => new HttpResponse(null, { status: 204 })));

    await expect(createPasswordResetApi(client).checkResetToken({ token: 'reset-token-1' })).resolves.toBeUndefined();

    expect(seen[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/reset-password/check', search: '' });
    expect(await bodyOf(0)).toEqual({ token: 'reset-token-1' });
  });

  it('rejects a used or unknown link with INVALID_RESET_TOKEN', async () => {
    const { client } = setup();
    server.use(
      http.post(`${BASE}/auth/reset-password/check`, () =>
        HttpResponse.json(apiError('INVALID_RESET_TOKEN'), { status: 400 }),
      ),
    );

    await expect(createPasswordResetApi(client).checkResetToken({ token: 'reset-token-1' })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it('hands a gateway 401 to the caller as it is: no session token, no refresh, no sign-out', async () => {
    const { storage, refresh, onAuthFailure, onAccountNotActive, setTokens, clearTokens, client } = setup();
    storage.setTokens({ accessToken: SESSION_TOKEN });
    setTokens.mockClear();
    server.use(
      http.post(`${BASE}/auth/reset-password/check`, () =>
        HttpResponse.json(apiError('MISSING_TOKEN'), { status: 401 }),
      ),
    );

    const failure = createPasswordResetApi(client).checkResetToken({ token: 'reset-token-1' });

    await expect(failure).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(failure).rejects.toMatchObject({ status: 401, code: 'MISSING_TOKEN' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.authorization).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    expect(onAuthFailure).not.toHaveBeenCalled();
    expect(onAccountNotActive).not.toHaveBeenCalled();
    expect(setTokens).not.toHaveBeenCalled();
    expect(clearTokens).not.toHaveBeenCalled();
  });
});

describe('taking over an assigned case', () => {
  const assigned = { id: CASE_ID };

  it('asks to take over only when told to', async () => {
    const { client } = setup();
    server.use(http.post(`${BASE}/moderation/cases/${CASE_ID}/assign`, () => HttpResponse.json(assigned)));
    const moderation = createModerationApi(client);

    await moderation.assignModerationCase(CASE_ID);
    await moderation.assignModerationCase(CASE_ID, { takeOver: false });
    await moderation.assignModerationCase(CASE_ID, { takeOver: true });

    expect(seen.map((r) => r.search)).toEqual(['', '', '?takeOver=true']);
  });

  it('passes CASE_ASSIGNED to the caller', async () => {
    const { client } = setup();
    server.use(
      http.post(`${BASE}/moderation/cases/${CASE_ID}/assign`, () =>
        HttpResponse.json(apiError('CASE_ASSIGNED'), { status: 409 }),
      ),
    );

    await expect(createModerationApi(client).assignModerationCase(CASE_ID)).rejects.toMatchObject({
      code: 'CASE_ASSIGNED',
    });
  });
});
