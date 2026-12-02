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
 *
 * jsdom has no Web Locks. The last describe stubs them (#804), as `session.test.ts` does.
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

// #804: with Web Locks, B's sign-in waits for the lock that A's refresh holds, so A's refresh
// answers first. Stubbed here as `session.test.ts` does (`withLocks`).
describe("a 403 for A's refresh while B's sign-in waits for Web Locks (#804)", () => {
  /** Answers a test left held, so that a failed test's refresh does not stay in flight for the next. */
  const heldAnswers: Array<() => void> = [];

  afterEach(() => {
    heldAnswers.splice(0).forEach((answer) => answer());
    delete (navigator as { locks?: LockManager }).locks;
  });

  /**
   * One exclusive lock, granted in the order asked for. An `ifAvailable` request gets `null`
   * while the lock is held; any other request waits for its turn. `queued()` counts the requests
   * waiting behind the holder.
   */
  function withLocks() {
    let held = false;
    const waiting: Array<() => void> = [];
    const release = () => {
      const next = waiting.shift();
      if (next) {
        next();
      } else {
        held = false;
      }
    };
    const request = (
      name: string,
      optionsOrCallback: LockOptions | ((lock: Lock | null) => unknown),
      maybeCallback?: (lock: Lock | null) => unknown,
    ) => {
      const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback;
      const callback = (typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback)!;
      if (options.ifAvailable && held) {
        return Promise.resolve().then(() => callback(null));
      }
      return new Promise<unknown>((resolve, reject) => {
        const start = () => {
          Promise.resolve()
            .then(() => callback({ name, mode: 'exclusive' } as Lock))
            .then(
              (value) => {
                release();
                resolve(value);
              },
              (error: unknown) => {
                release();
                reject(error);
              },
            );
        };
        if (held) {
          waiting.push(start);
        } else {
          held = true;
          start();
        }
      });
    };
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
    return { queued: () => waiting.length };
  }

  /**
   * A's PATCH gets a 401, and A's refresh goes out holding the lock. Its answer, a 403
   * USER_NOT_ACTIVE, waits for `answerRefresh`. Every state of the store is recorded, and so is
   * every request that reaches the server, in its order.
   */
  async function refreshOfAHoldingTheLock() {
    const locks = withLocks();
    const refreshAnswer = deferred();
    heldAnswers.push(refreshAnswer.resolve);
    const reached: string[] = [];
    server.use(
      http.patch(`${API_BASE}/users/me`, () => {
        reached.push('patch');
        return HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'expired', 'trace-p'), { status: 401 });
      }),
      http.post(`${API_BASE}/auth/refresh-token`, async () => {
        reached.push('refresh');
        await refreshAnswer.promise;
        return notActive('USER_NOT_ACTIVE');
      }),
      http.post(`${API_BASE}/auth/logout`, () => {
        reached.push('revoke');
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const runtime = signedInAsA();
    server.use(
      http.post(`${API_BASE}/auth/login`, () => {
        reached.push('login');
        return HttpResponse.json(authResponse(ACCOUNT_B, 'token-B'));
      }),
    );
    const states: Array<{ lifecycle: string; userId: string | null }> = [];
    const unsubscribe = runtime.authStore.subscribe((state) => {
      states.push({ lifecycle: state.lifecycle, userId: state.user?.id ?? null });
    });
    const savedByA = runtime.sdk.usersApi
      .updateMyProfile({ displayName: 'Form of A' })
      .catch((error: unknown) => error);
    await waitFor(() => expect(reached).toEqual(['patch', 'refresh']));
    return {
      runtime,
      locks,
      states,
      unsubscribe,
      reached,
      savedByA,
      answerRefresh: () => refreshAnswer.resolve(),
    };
  }

  const signInAsBTakingItsTurn = (runtime: WebAppRuntime) =>
    runtime.authSession.signIn(() =>
      runtime.sdk.authApi.login({ email: ACCOUNT_B.email, password: 'password-1' }),
    );

  it('restricts A, still live when its refresh gets the 403, and then leaves B unrestricted', async () => {
    const { runtime, locks, states, unsubscribe, reached, savedByA, answerRefresh } =
      await refreshOfAHoldingTheLock();
    // B's sign-in is queued behind A's refresh, which holds the lock: its login has not gone out.
    const signingIn = signInAsBTakingItsTurn(runtime);
    await waitFor(() => expect(locks.queued()).toBe(1));
    expect(reached).toEqual(['patch', 'refresh']);

    answerRefresh();
    await signingIn;
    unsubscribe();

    expect(await savedByA).toBeInstanceOf(UnauthorizedError);
    expect(reached).toEqual(['patch', 'refresh', 'login']);
    // A's own session was restricted first, as it should be, and B's sign-in then replaced it.
    const restricted = states.findIndex(
      (state) => state.lifecycle === 'account-restricted' && state.userId === ACCOUNT_A.id,
    );
    expect(restricted).toBeGreaterThanOrEqual(0);
    expect(states.slice(restricted + 1)).toContainEqual({ lifecycle: 'authenticated', userId: ACCOUNT_B.id });
    expectActiveAsB(runtime);
  });

  it('restricts nothing when A signed out first, and leaves B unrestricted', async () => {
    const { runtime, locks, states, unsubscribe, reached, savedByA, answerRefresh } =
      await refreshOfAHoldingTheLock();
    // A signs out: its session ends at once, and its revoke is queued behind A's refresh.
    const signingOut = runtime.authSession.logout();
    expect(runtime.authStore.getState().user).toBeNull();
    await waitFor(() => expect(locks.queued()).toBe(1));
    // B's sign-in is queued behind the revoke. Neither has gone out.
    const signingIn = signInAsBTakingItsTurn(runtime);
    await waitFor(() => expect(locks.queued()).toBe(2));
    expect(reached).toEqual(['patch', 'refresh']);

    answerRefresh();
    await signingOut;
    await signingIn;
    unsubscribe();

    expect(await savedByA).toBeInstanceOf(UnauthorizedError);
    expect(states.map((state) => state.lifecycle)).not.toContain('account-restricted');
    // A's revoke took its turn first, then B's sign-in.
    expect(reached).toEqual(['patch', 'refresh', 'revoke', 'login']);
    expectActiveAsB(runtime);
  });
});
