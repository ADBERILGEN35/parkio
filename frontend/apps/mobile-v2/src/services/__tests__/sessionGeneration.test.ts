/**
 * Through the real api client, refresh handler, sign-in and sign-out; only the HTTP adapter is
 * replaced, by a fake gateway:
 * - #786: a request acts only on the session it was sent under;
 * - #795: a refresh that started under an earlier session never ends the current one;
 * - #801: nor does a 403 for an account that is not active, for an earlier session's request.
 */

import { AccountNotActiveError, UnauthorizedError } from '@parkio/api-client';
import type { AuthResponse } from '@parkio/types';
import {
  clearPendingAuthGateIntent,
  peekPendingAuthGateIntent,
  setPendingAuthGateIntent,
} from '@/features/auth/authGateIntents';
import { useAuthStore } from '@/state/authStore';
import {
  gatewayErrorBody,
  installFakeGateway,
  type GatewayReply,
  type GatewayRoute,
} from '@/test/fakeGateway';
import { usersApi } from '../api';
import { adoptSession, signOut } from '../auth';
import {
  __resetSecureStoreCoordinatorForTests,
  __setSecureStoreBackendForTests,
  type SecureStoreBackend,
} from '../secureStore';
import { tokenStorage } from '../tokenStorage';

class MemoryBackend implements SecureStoreBackend {
  map = new Map<string, string>();
  failWrites = false;
  async getItemAsync(key: string) {
    return this.map.get(key) ?? null;
  }
  async setItemAsync(key: string, value: string) {
    if (this.failWrites) {
      throw new Error('keystore unavailable');
    }
    this.map.set(key, value);
  }
  async deleteItemAsync(key: string) {
    this.map.delete(key);
  }
}

const SESSION_KEY = 'parkio.session.v1';

function userOf(id: string) {
  return { id, email: `${id}@parkio.dev`, roles: ['USER'], status: 'ACTIVE', emailVerified: true };
}

function signInResponse(id: string): AuthResponse {
  return {
    accessToken: `access-${id}`,
    refreshToken: `refresh-${id}`,
    tokenType: 'Bearer',
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
    user: userOf(id),
  } as AuthResponse;
}

/** Lets pending promise callbacks and timers run until `condition` holds. */
async function until(condition: () => boolean) {
  for (let turn = 0; turn < 100 && !condition(); turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(condition()).toBe(true);
}

/** Lets pending promise callbacks and timers run, so that work nobody awaits has happened. */
async function settle() {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

let backend: MemoryBackend;
let uninstall: () => void = () => undefined;

function gateway(routes: Record<string, GatewayRoute>) {
  const installed = installFakeGateway(routes);
  uninstall = installed.uninstall;
  return installed.seen;
}

beforeEach(() => {
  backend = new MemoryBackend();
  __setSecureStoreBackendForTests(backend);
  __resetSecureStoreCoordinatorForTests();
  useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
});

afterEach(async () => {
  uninstall();
  clearPendingAuthGateIntent();
  await tokenStorage.clearDurable();
  __setSecureStoreBackendForTests(null);
  __resetSecureStoreCoordinatorForTests();
});

describe('a request and the session it was sent under (#786)', () => {
  it('is not replayed under another account that signed in before its 401 arrived', async () => {
    await adoptSession(signInResponse('user-a'));
    let answerA: (reply: GatewayReply) => void = () => undefined;
    const seen = gateway({
      'PATCH /users/me': ({ authorization }) =>
        authorization === 'Bearer access-user-a'
          ? new Promise<GatewayReply>((resolve) => {
              answerA = resolve;
            })
          : { status: 200, data: { id: 'user-b', displayName: 'A' } },
      'POST /auth/logout': () => ({ status: 204 }),
      'POST /auth/refresh-token': () => ({
        status: 200,
        data: { accessToken: 'access-user-b-2', refreshToken: 'refresh-user-b-2', user: userOf('user-b') },
      }),
    });

    // A's change goes out under A's session, and its answer is slow.
    const saved = usersApi.updateMyProfile({ displayName: 'A' });
    await until(() => seen.length === 1);
    // Meanwhile A signs out on this phone, and B signs in.
    await signOut();
    await adoptSession(signInResponse('user-b'));
    // A's token is revoked by now.
    answerA({ status: 401, data: gatewayErrorBody('TOKEN_REVOKED') });

    await expect(saved).rejects.toBeInstanceOf(UnauthorizedError);
    // No refresh with B's token, and no replay of A's change under B.
    expect(seen.map(({ call, authorization }) => `${call} ${authorization ?? ''}`.trim())).toEqual([
      'PATCH /users/me Bearer access-user-a',
      'POST /auth/logout',
    ]);
    // B's session is untouched.
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().user?.id).toBe('user-b');
    expect(tokenStorage.getAccessToken()).toBe('access-user-b');
    expect(tokenStorage.getRefreshToken()).toBe('refresh-user-b');
  });

  it('is replayed after a refresh that only rotates the tokens, which keeps the session generation', async () => {
    await adoptSession(signInResponse('user-a'));
    const generation = useAuthStore.getState().sessionGeneration;
    const seen = gateway({
      'PATCH /users/me': ({ authorization }) =>
        authorization === 'Bearer access-user-a-2'
          ? { status: 200, data: { id: 'user-a', displayName: 'A' } }
          : { status: 401, data: gatewayErrorBody('INVALID_TOKEN') },
      'POST /auth/refresh-token': () => ({
        status: 200,
        data: { accessToken: 'access-user-a-2', refreshToken: 'refresh-user-a-2', user: userOf('user-a') },
      }),
    });

    await expect(usersApi.updateMyProfile({ displayName: 'A' })).resolves.toEqual({
      id: 'user-a',
      displayName: 'A',
    });

    expect(seen.map(({ call, authorization }) => `${call} ${authorization ?? ''}`.trim())).toEqual([
      'PATCH /users/me Bearer access-user-a',
      'POST /auth/refresh-token Bearer access-user-a',
      'PATCH /users/me Bearer access-user-a-2',
    ]);
    expect(useAuthStore.getState().sessionGeneration).toBe(generation);
    expect(useAuthStore.getState().user?.id).toBe('user-a');
  });

  // The refresh handler ends the session itself here, so it no longer relies on onAuthFailure,
  // which the api client now skips once the request's session has ended (#786).
  it('still ends the session, stored record included, when a refresh cannot store its rotated tokens', async () => {
    await adoptSession(signInResponse('user-a'));
    expect(backend.map.has(SESSION_KEY)).toBe(true);
    backend.failWrites = true;
    gateway({
      'PATCH /users/me': () => ({ status: 401, data: gatewayErrorBody('INVALID_TOKEN') }),
      'POST /auth/refresh-token': () => ({
        status: 200,
        data: { accessToken: 'access-user-a-2', refreshToken: 'refresh-user-a-2', user: userOf('user-a') },
      }),
    });

    await expect(usersApi.updateMyProfile({ displayName: 'A' })).rejects.toBeInstanceOf(UnauthorizedError);

    // The stored record's delete is not awaited.
    await until(() => !backend.map.has(SESSION_KEY));
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(tokenStorage.getAccessToken()).toBeNull();
    expect(tokenStorage.getRefreshToken()).toBeNull();
  });
});

/** What B was about to do when the sign-in prompt came up: it must survive whatever A's session does. */
const intentOfB = { intent: 'facility-detail', facilityId: 'facility-1' } as const;

/**
 * A's request gets a 401 and its refresh goes out, held there. A signs out, which revokes that
 * refresh token, and B signs in, with an auth-gate intent pending. Returns A's request and the
 * refresh's answer to give.
 */
async function refreshOutAcrossASignOutAndBSignIn(routes: Record<string, GatewayRoute> = {}) {
  await adoptSession(signInResponse('user-a'));
  let answer: (reply: GatewayReply) => void = () => undefined;
  const seen = gateway({
    'PATCH /users/me': () => ({ status: 401, data: gatewayErrorBody('INVALID_TOKEN') }),
    'POST /auth/refresh-token': () =>
      new Promise<GatewayReply>((resolve) => {
        answer = resolve;
      }),
    'POST /auth/logout': () => ({ status: 204 }),
    ...routes,
  });
  const savedByA = usersApi.updateMyProfile({ displayName: 'A' }).catch((error: unknown) => error);
  await until(() => seen.some(({ call }) => call === 'POST /auth/refresh-token'));
  await signOut();
  await adoptSession(signInResponse('user-b'));
  setPendingAuthGateIntent(intentOfB);
  return { seen, savedByA, answerRefresh: (reply: GatewayReply) => answer(reply) };
}

/** Signed in as `id`, active, with its tokens and stored record, and its pending intent kept. */
function expectSignedInAs(id: string) {
  expect(useAuthStore.getState().status).toBe('authenticated');
  expect(useAuthStore.getState().user?.id).toBe(id);
  expect(tokenStorage.getAccessToken()).toBe(`access-${id}`);
  expect(tokenStorage.getRefreshToken()).toBe(`refresh-${id}`);
  expect(backend.map.get(SESSION_KEY)).toContain(`refresh-${id}`);
  expect(peekPendingAuthGateIntent()).toEqual(intentOfB);
}

// #795: a refresh that started under an earlier session never ends the session the app has now. It
// takes a refresh still out across a whole sign-out and sign-in.
describe('a refresh that started under an earlier session (#795)', () => {
  const rejectedRefresh: GatewayReply = { status: 401, data: gatewayErrorBody('INVALID_REFRESH_TOKEN') };
  /** A spent token rotated, but no new pair in the answer. */
  const refreshWithoutTokens: GatewayReply = {
    status: 200,
    data: { accessToken: 'access-user-a-2', user: userOf('user-a') },
  };
  const rotatedForA: GatewayReply = {
    status: 200,
    data: { accessToken: 'access-user-a-2', refreshToken: 'refresh-user-a-2', user: userOf('user-a') },
  };

  it.each([
    ['is refused with a 401', rejectedRefresh],
    ['answers without rotated tokens', refreshWithoutTokens],
  ])("leaves B signed in when A's refresh %s after A signed out and B signed in", async (_label, reply) => {
    const { savedByA, answerRefresh } = await refreshOutAcrossASignOutAndBSignIn();

    answerRefresh(reply);

    expect(await savedByA).toBeInstanceOf(UnauthorizedError);
    await settle();
    expectSignedInAs('user-b');
  });

  it.each([
    ["answers with A's rotated tokens", rotatedForA],
    ['is refused with a 401', rejectedRefresh],
    ['answers without rotated tokens', refreshWithoutTokens],
  ])("leaves B signed in when B's request joins A's refresh, which %s", async (_label, reply) => {
    const { seen, savedByA, answerRefresh } = await refreshOutAcrossASignOutAndBSignIn({
      'GET /users/me': () => ({ status: 401, data: gatewayErrorBody('INVALID_TOKEN') }),
    });
    // B's request gets a 401 while A's refresh is still out, and joins it.
    const loadedByB = usersApi.getMyProfile().catch((error: unknown) => error);
    await until(() => seen.some(({ call }) => call === 'GET /users/me'));

    // A's refresh answers, but A has signed out since.
    answerRefresh(reply);

    expect(await savedByA).toBeInstanceOf(UnauthorizedError);
    // B's request fails; B's session stays.
    expect(await loadedByB).toBeInstanceOf(UnauthorizedError);
    expect(seen.filter(({ call }) => call === 'POST /auth/refresh-token')).toHaveLength(1);
    await settle();
    expectSignedInAs('user-b');
  });

  // AU-1: the rotated token is valid on the server and kept nowhere; A's sign-out sent the old one.
  it("ends the token that A's late refresh brings, as A has signed out", async () => {
    const { seen, savedByA, answerRefresh } = await refreshOutAcrossASignOutAndBSignIn();
    const ended = () =>
      seen.filter(({ call }) => call === 'POST /auth/logout').map(({ body }) => (body as { refreshToken: string }).refreshToken);
    expect(ended()).toEqual(['refresh-user-a']);

    answerRefresh(rotatedForA);
    await savedByA;
    await settle();

    expect(ended()).toEqual(['refresh-user-a', 'refresh-user-a-2']);
    expectSignedInAs('user-b');
  });

  it("still signs B out when a later refresh of B's own finds no session", async () => {
    const { seen, answerRefresh } = await refreshOutAcrossASignOutAndBSignIn({
      'GET /users/me': () => ({ status: 401, data: gatewayErrorBody('INVALID_TOKEN') }),
    });
    const loadedByB = usersApi.getMyProfile().catch((error: unknown) => error);
    await until(() => seen.some(({ call }) => call === 'GET /users/me'));
    answerRefresh(rotatedForA);
    await loadedByB;
    await settle();
    expectSignedInAs('user-b');

    // B's refresh token is gone now; only its access token is left. B's next 401 finds no session:
    // that refresh is B's own, and ends B's session.
    tokenStorage.clearTokens();
    tokenStorage.setTokens({ accessToken: 'access-user-b' });
    await expect(usersApi.getMyProfile()).rejects.toBeInstanceOf(UnauthorizedError);

    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(tokenStorage.getAccessToken()).toBeNull();
  });

  it.each([
    ['is refused with a 401', rejectedRefresh],
    ['answers without rotated tokens', refreshWithoutTokens],
  ])('still signs out when a refresh within one session %s', async (_label, reply) => {
    await adoptSession(signInResponse('user-a'));
    gateway({
      'PATCH /users/me': () => ({ status: 401, data: gatewayErrorBody('INVALID_TOKEN') }),
      'POST /auth/refresh-token': () => reply,
    });

    await expect(usersApi.updateMyProfile({ displayName: 'A' })).rejects.toBeInstanceOf(UnauthorizedError);

    // The stored record's delete is not awaited.
    await until(() => !backend.map.has(SESSION_KEY));
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(tokenStorage.getAccessToken()).toBeNull();
    expect(tokenStorage.getRefreshToken()).toBeNull();
  });
});

// #801: a 403 for an account that is not active acts only on the session its request was sent
// under. A late one of A's, after A signed out and B signed in, leaves B active.
describe('a 403 for an account that is not active (#801)', () => {
  it("leaves B active when a 403 for one of A's requests arrives after A signed out and B signed in", async () => {
    await adoptSession(signInResponse('user-a'));
    let answerA: (reply: GatewayReply) => void = () => undefined;
    const seen = gateway({
      'GET /users/me': () =>
        new Promise<GatewayReply>((resolve) => {
          answerA = resolve;
        }),
      'POST /auth/logout': () => ({ status: 204 }),
    });
    const loadedByA = usersApi.getMyProfile().catch((error: unknown) => error);
    await until(() => seen.some(({ call }) => call === 'GET /users/me'));
    await signOut();
    await adoptSession(signInResponse('user-b'));
    setPendingAuthGateIntent(intentOfB);

    // A's account was deactivated meanwhile.
    answerA({ status: 403, data: gatewayErrorBody('ACCOUNT_NOT_ACTIVE') });

    expect(await loadedByA).toBeInstanceOf(AccountNotActiveError);
    await settle();
    expectSignedInAs('user-b');
  });

  it("leaves B active when A's refresh call gets a 403 after A signed out and B signed in", async () => {
    const { savedByA, answerRefresh } = await refreshOutAcrossASignOutAndBSignIn();

    answerRefresh({ status: 403, data: gatewayErrorBody('USER_NOT_ACTIVE') });

    // A's request gets the refresh call's 403; no hard logout, no suspension.
    expect(await savedByA).toBeInstanceOf(AccountNotActiveError);
    await settle();
    expectSignedInAs('user-b');
  });

  // #804: today's behaviour, pinned. A request of B's that joined A's refresh fails with that
  // refresh call's 403, once; B stays active. Before #801, B was suspended too.
  it("leaves B active when B's request joins A's refresh and that refresh gets a 403, and fails that request once", async () => {
    const { seen, savedByA, answerRefresh } = await refreshOutAcrossASignOutAndBSignIn({
      'GET /users/me': () => ({ status: 401, data: gatewayErrorBody('INVALID_TOKEN') }),
    });
    // B's request gets a 401 while A's refresh is still out, and joins it.
    const loadedByB = usersApi.getMyProfile().catch((error: unknown) => error);
    await until(() => seen.some(({ call }) => call === 'GET /users/me'));

    answerRefresh({ status: 403, data: gatewayErrorBody('USER_NOT_ACTIVE') });

    expect(await savedByA).toBeInstanceOf(AccountNotActiveError);
    expect(await loadedByB).toBeInstanceOf(AccountNotActiveError);
    // One refresh, and B's request is not sent again.
    expect(seen.filter(({ call }) => call === 'POST /auth/refresh-token')).toHaveLength(1);
    expect(seen.filter(({ call }) => call === 'GET /users/me')).toHaveLength(1);
    await settle();
    expectSignedInAs('user-b');
  });

  it("still suspends B for a 403 on B's own request", async () => {
    await adoptSession(signInResponse('user-b'));
    gateway({
      'GET /users/me': () => ({ status: 403, data: gatewayErrorBody('ACCOUNT_NOT_ACTIVE') }),
    });

    await expect(usersApi.getMyProfile()).rejects.toBeInstanceOf(AccountNotActiveError);

    expect(useAuthStore.getState().status).toBe('suspended');
    expect(useAuthStore.getState().user?.id).toBe('user-b');
  });
});
