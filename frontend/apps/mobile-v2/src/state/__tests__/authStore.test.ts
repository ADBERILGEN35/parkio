/**
 * #786: the session generation the api client checks on a 401. It changes when a session starts
 * or ends, and stays while one session goes on.
 */

import type { User } from '@parkio/types';
import { useAuthStore, type AuthStatus } from '../authStore';

function userOf(id: string, overrides: Partial<User> = {}): User {
  return {
    id,
    email: `${id}@parkio.dev`,
    roles: ['USER'],
    status: 'ACTIVE',
    emailVerified: true,
    ...overrides,
  } as User;
}

function generation() {
  return useAuthStore.getState().sessionGeneration;
}

function startAs(status: AuthStatus, user: User | null) {
  useAuthStore.setState({ status, user, sessionEpoch: 0, sessionGeneration: 7 });
}

describe('the session generation (#786)', () => {
  describe('changes when a session starts or ends', () => {
    it('at a sign-in', () => {
      startAs('anonymous', null);

      useAuthStore.getState().setSession(userOf('user-a'));

      expect(generation()).toBe(8);
    });

    it('at a sign-in as the same account again', () => {
      startAs('authenticated', userOf('user-a'));

      useAuthStore.getState().setSession(userOf('user-a'));

      expect(generation()).toBe(8);
    });

    it.each<AuthStatus>(['authenticated', 'suspended', 'restorePending', 'bootstrapping'])(
      'at a sign-out or hard logout from %s',
      (status) => {
        startAs(status, status === 'authenticated' || status === 'suspended' ? userOf('user-a') : null);

        useAuthStore.getState().clearSession();

        expect(generation()).toBe(8);
      },
    );

    it('when a refresh brings another account than the one signed in', () => {
      startAs('authenticated', userOf('user-a'));

      useAuthStore.getState().setRefreshedSession(userOf('user-b'));

      expect(generation()).toBe(8);
      expect(useAuthStore.getState().user?.id).toBe('user-b');
    });
  });

  describe('stays while one session goes on', () => {
    it('when a refresh rotates the tokens', () => {
      startAs('authenticated', userOf('user-a'));

      useAuthStore.getState().setRefreshedSession(userOf('user-a'));

      expect(generation()).toBe(7);
    });

    it("when the user's profile or roles change", () => {
      startAs('authenticated', userOf('user-a'));

      useAuthStore.getState().setRefreshedSession(userOf('user-a', { roles: ['USER', 'MODERATOR'] }));

      expect(generation()).toBe(7);
      expect(useAuthStore.getState().user?.roles).toEqual(['USER', 'MODERATOR']);
    });

    it.each<AuthStatus>(['bootstrapping', 'restorePending'])(
      'when a cold start restores the stored session (%s)',
      (status) => {
        startAs(status, null);

        useAuthStore.getState().setRefreshedSession(userOf('user-a'));

        expect(generation()).toBe(7);
        expect(useAuthStore.getState().status).toBe('authenticated');
      },
    );

    it('when the account is suspended', () => {
      startAs('authenticated', userOf('user-a'));

      useAuthStore.getState().markSuspended();

      expect(generation()).toBe(7);
    });

    it('at a sign-out with no session left to end', () => {
      startAs('anonymous', null);

      useAuthStore.getState().clearSession();

      expect(generation()).toBe(7);
      // The epoch still moves, as before.
      expect(useAuthStore.getState().sessionEpoch).toBe(1);
    });
  });
});
