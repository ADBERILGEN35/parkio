import { AccountNotActiveError, UnauthorizedError } from '@parkio/api-client';
import type { User } from '@parkio/types';
import { waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, createTestQueryClient } from '@/test/utils';

/**
 * #801: a 403 for an account that is not active acts only on the session its request was sent
 * under, through the real SDK transport and web session. A late one of A's, after B signed in in
 * this tab, leaves B's session as it is. Synthetic identities and MSW-mocked network only.
 */
const ACCOUNT_A: User = {
  id: '1a1a1a1a-0000-4000-8000-00000000000a',
  email: 'synthetic-a@parkio.test',
  status: 'ACTIVE',
  roles: ['USER'],
};
const ACCOUNT_B: User = {
  id: '2b2b2b2b-0000-4000-8000-00000000000b',
  email: 'synthetic-b@parkio.test',
  status: 'ACTIVE',
  roles: ['USER'],
};

function authResponse(user: User, accessToken: string) {
  return {
    accessToken,
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
    user,
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const notActive = (code: string) =>
  HttpResponse.json(apiErrorBody(code, 'not active', 'trace-403'), { status: 403 });

const runtimes: WebAppRuntime[] = [];

afterEach(() => {
  runtimes.splice(0).forEach((runtime) => runtime.dispose());
});

function signedInAsA() {
  const runtime = createTestAppRuntime(createTestQueryClient(), ['/']);
  runtimes.push(runtime);
  runtime.authStore.getState().setSession('token-A', ACCOUNT_A);
  server.use(
    http.post(`${API_BASE}/auth/login`, () => HttpResponse.json(authResponse(ACCOUNT_B, 'token-B'))),
  );
  return runtime;
}

async function signInAsB(runtime: WebAppRuntime) {
  await runtime.authSession.signIn(() =>
    runtime.sdk.authApi.login({ email: ACCOUNT_B.email, password: 'password-1' }),
  );
  expectActiveAsB(runtime);
}

function expectActiveAsB(runtime: WebAppRuntime) {
  const state = runtime.authStore.getState();
  expect(state.user?.id).toBe(ACCOUNT_B.id);
  expect(state.accessToken).toBe('token-B');
  expect(state.lifecycle).toBe('authenticated');
  expect(state.restriction).toBeNull();
  expect(state.suspended).toBe(false);
}

describe('a late 403 for an account that is not active (#801)', () => {
  it("leaves B's session unrestricted when it answers one of A's requests after B signed in", async () => {
    const lateAnswer = deferred();
    let sent = 0;
    server.use(
      http.get(`${API_BASE}/users/me`, async () => {
        sent += 1;
        await lateAnswer.promise;
        return notActive('ACCOUNT_NOT_ACTIVE');
      }),
    );
    const runtime = signedInAsA();
    const loadedByA = runtime.sdk.usersApi.getMyProfile().catch((error: unknown) => error);
    await waitFor(() => expect(sent).toBe(1));
    await signInAsB(runtime);

    // A's account was deactivated meanwhile.
    lateAnswer.resolve();

    expect(await loadedByA).toBeInstanceOf(AccountNotActiveError);
    expectActiveAsB(runtime);
  });

  // jsdom has no Web Locks, so B's sign-in does not wait for A's refresh, as in a browser without
  // them. With Web Locks the sign-in waits its turn, and A's refresh answers first.
  it("leaves B's session unrestricted when A's refresh call gets a 403 after B signed in", async () => {
    const refreshAnswer = deferred();
    let refreshes = 0;
    server.use(
      http.patch(`${API_BASE}/users/me`, () =>
        HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'expired', 'trace-p'), { status: 401 }),
      ),
      http.post(`${API_BASE}/auth/refresh-token`, async () => {
        refreshes += 1;
        await refreshAnswer.promise;
        return notActive('USER_NOT_ACTIVE');
      }),
    );
    const runtime = signedInAsA();
    const savedByA = runtime.sdk.usersApi
      .updateMyProfile({ displayName: 'Form of A' })
      .catch((error: unknown) => error);
    await waitFor(() => expect(refreshes).toBe(1));
    await signInAsB(runtime);

    refreshAnswer.resolve();

    // The refresh finds its session ended and keeps B's. A's request fails with its own 401.
    expect(await savedByA).toBeInstanceOf(UnauthorizedError);
    expectActiveAsB(runtime);
  });

  it("still restricts B's session for a 403 on B's own request", async () => {
    server.use(http.get(`${API_BASE}/users/me`, () => notActive('ACCOUNT_NOT_ACTIVE')));
    const runtime = signedInAsA();
    await signInAsB(runtime);

    await expect(runtime.sdk.usersApi.getMyProfile()).rejects.toBeInstanceOf(AccountNotActiveError);

    const state = runtime.authStore.getState();
    expect(state.lifecycle).toBe('account-restricted');
    expect(state.restriction).toBe('ACCOUNT_NOT_ACTIVE');
  });
});
