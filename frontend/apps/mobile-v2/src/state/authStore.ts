import { create } from 'zustand';
import type { User } from '@parkio/types';

/**
 * In-memory session state. Persistence lives in `secureStore`/`tokenStorage`;
 * this store is the single UI-facing source of truth for "who is signed in".
 *
 * `restorePending`: the cold-start restore failed transiently (offline, timeout,
 * 5xx, 429). The stored session is kept, the app shows that it is waiting, and
 * the restore is retried (#672).
 */
export type AuthStatus =
  | 'bootstrapping'
  | 'restorePending'
  | 'authenticated'
  | 'anonymous'
  | 'suspended';

export const STAFF_ROLES = ['MODERATOR', 'ADMIN', 'SUPER_ADMIN'] as const;
export const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN'] as const;

interface AuthState {
  status: AuthStatus;
  user: User | null;
  /**
   * Monotonic counter bumped on every sign-out. An async flow (e.g. the
   * single-flight refresh) captures the epoch when it starts and discards its
   * result if the epoch moved — a late success cannot resurrect a dead session.
   */
  sessionEpoch: number;
  /**
   * The session generation the api client checks on a 401 (#777, #786), and on a 403 for an
   * account that is not active (#801): a request acts only on the session it was sent under, so it
   * is never refreshed for, replayed under, or suspended in, another one.
   * It changes when a session starts or ends: a sign-in, a sign-out or hard logout, or another
   * account's session. It stays when a refresh rotates the tokens, when a cold start restores the
   * stored session, when the user's profile or roles change, and on suspension.
   */
  sessionGeneration: number;
  /** A sign-in or registration: always a new session. */
  setSession: (user: User) => void;
  /**
   * The user of a refreshed or restored session: the same session, so the generation stays,
   * unless the user is another account than the one signed in.
   */
  setRefreshedSession: (user: User) => void;
  clearSession: () => void;
  markSuspended: () => void;
  /** Cold start only: the restore failed transiently, but the stored session may be valid. */
  markRestorePending: () => void;
  finishBootstrap: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  status: 'bootstrapping',
  user: null,
  sessionEpoch: 0,
  sessionGeneration: 0,
  setSession: (user) =>
    set((state) => ({
      user,
      status: 'authenticated',
      sessionGeneration: state.sessionGeneration + 1,
    })),
  setRefreshedSession: (user) =>
    set((state) => ({
      user,
      status: 'authenticated',
      sessionGeneration:
        state.user !== null && state.user.id !== user.id
          ? state.sessionGeneration + 1
          : state.sessionGeneration,
    })),
  clearSession: () =>
    set((state) => ({
      user: null,
      status: 'anonymous',
      sessionEpoch: state.sessionEpoch + 1,
      // Already signed out: no session ends here.
      sessionGeneration:
        state.status === 'anonymous' ? state.sessionGeneration : state.sessionGeneration + 1,
    })),
  markSuspended: () => set({ status: 'suspended' }),
  markRestorePending: () =>
    set((state) => (state.status === 'bootstrapping' ? { status: 'restorePending' } : {})),
  finishBootstrap: () =>
    set((state) => (state.status === 'bootstrapping' ? { status: 'anonymous' } : {})),
}));

export function rolesOf(user: User | null): string[] {
  return user?.roles ?? [];
}

export function isStaff(user: User | null): boolean {
  const roles = rolesOf(user);
  return STAFF_ROLES.some((role) => roles.includes(role));
}

export function isAdmin(user: User | null): boolean {
  const roles = rolesOf(user);
  return ADMIN_ROLES.some((role) => roles.includes(role));
}
