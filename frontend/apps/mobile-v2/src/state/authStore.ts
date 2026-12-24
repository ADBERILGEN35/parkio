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

/**
 * Why a session ended without the user signing out. `expired`: the server refused it (expired,
 * revoked, or a refresh that could not be kept). `passwordOutcomeUnknown`: the same after a
 * password change without an answer, which closes every session when it went through (CT-3).
 * The sign-in screen says so once.
 */
export type SessionEndReason = 'expired' | 'passwordOutcomeUnknown';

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
  /** Ends the session. `reason` only when it ended without the user signing out. */
  clearSession: (reason?: SessionEndReason) => void;
  /** Set by {@link clearSession} with a reason for a session that was open or being restored. */
  sessionEndReason: SessionEndReason | null;
  /**
   * A password change sent under session `generation` got no answer. Until this session proves that
   * it is still open, its end may mean that the password has changed.
   */
  notePasswordOutcomeUnknown: (generation: number) => void;
  passwordOutcomeUnknown: boolean;
  /** Returns the reason once and forgets it. */
  consumeSessionEndReason: () => SessionEndReason | null;
  /**
   * The user's own sign-out is running (push clean-up, server revoke, local clear). A request
   * refused in that window ends nothing the user did not ask to end, so {@link clearSession}
   * records no reason. Returns the release; releases are idempotent.
   */
  beginUserSignOut: () => () => void;
  userSignOutsInProgress: number;
  markSuspended: () => void;
  /** Cold start only: the restore failed transiently, but the stored session may be valid. */
  markRestorePending: () => void;
  finishBootstrap: () => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'bootstrapping',
  user: null,
  sessionEpoch: 0,
  sessionGeneration: 0,
  sessionEndReason: null,
  passwordOutcomeUnknown: false,
  userSignOutsInProgress: 0,
  setSession: (user) =>
    set((state) => ({
      user,
      status: 'authenticated',
      sessionGeneration: state.sessionGeneration + 1,
      sessionEndReason: null,
      passwordOutcomeUnknown: false,
    })),
  setRefreshedSession: (user) =>
    set((state) => ({
      user,
      status: 'authenticated',
      // A change that went through leaves no session that could be refreshed.
      passwordOutcomeUnknown: false,
      sessionGeneration:
        state.user !== null && state.user.id !== user.id
          ? state.sessionGeneration + 1
          : state.sessionGeneration,
    })),
  clearSession: (reason) =>
    set((state) => ({
      user: null,
      status: 'anonymous',
      sessionEpoch: state.sessionEpoch + 1,
      // Already signed out: no session ends here.
      sessionGeneration:
        state.status === 'anonymous' ? state.sessionGeneration : state.sessionGeneration + 1,
      // A cold start that finds its stored session refused has nothing on screen to explain. Inside
      // the user's own sign-out only an unanswered password change needs a word: sent again, the
      // change is such a sign-out too.
      sessionEndReason:
        reason &&
        (state.userSignOutsInProgress === 0 || state.passwordOutcomeUnknown) &&
        (state.status === 'authenticated' || state.status === 'restorePending')
          ? state.passwordOutcomeUnknown
            ? 'passwordOutcomeUnknown'
            : reason
          : state.status === 'anonymous'
            ? state.sessionEndReason
            : null,
      passwordOutcomeUnknown: false,
    })),
  notePasswordOutcomeUnknown: (generation) =>
    set((state) => {
      if (state.sessionGeneration === generation) return { passwordOutcomeUnknown: true };
      // Another request learned first that the session is over; the sign-in page may be open.
      return state.status === 'anonymous' ? { sessionEndReason: 'passwordOutcomeUnknown' } : {};
    }),
  consumeSessionEndReason: () => {
    const reason = get().sessionEndReason;
    if (reason !== null) set({ sessionEndReason: null });
    return reason;
  },
  beginUserSignOut: () => {
    set((state) => ({ userSignOutsInProgress: state.userSignOutsInProgress + 1 }));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      set((state) => ({ userSignOutsInProgress: Math.max(0, state.userSignOutsInProgress - 1) }));
    };
  },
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
