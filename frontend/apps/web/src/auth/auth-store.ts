import type { User } from '@parkio/types';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { clearPendingProfile, clearPendingProfileOf } from './pendingProfile';

export type AuthAccountStatus = 'ACTIVE' | 'SUSPENDED' | 'BANNED' | string;
export type AuthRestriction = 'ACCOUNT_NOT_ACTIVE' | 'ACCOUNT_NOT_VERIFIED';
export type AuthLifecycle =
  | 'bootstrapping'
  | 'anonymous'
  | 'authenticated'
  | 'provisioning'
  | 'account-restricted';

interface AnonymousIdentity {
  readonly state: 'anonymous';
  readonly userId: null;
  readonly roles: readonly [];
  readonly accountStatus: null;
  readonly restriction: null;
}

interface SessionIdentity {
  readonly state: 'authenticated' | 'provisioning';
  readonly userId: string;
  readonly roles: readonly string[];
  readonly accountStatus: AuthAccountStatus;
  readonly restriction: null;
}

interface RestrictedIdentity {
  readonly state: 'account-restricted';
  readonly userId: string | null;
  readonly roles: readonly string[];
  readonly accountStatus: AuthAccountStatus | null;
  readonly restriction: AuthRestriction;
}

export type AuthIdentity = AnonymousIdentity | SessionIdentity | RestrictedIdentity;

export interface AuthIdentityChange {
  readonly previous: AuthIdentity;
  readonly current: AuthIdentity;
  readonly sessionEpoch: number;
}

export interface AuthState {
  accessToken: string | null;
  user: User | null;
  roles: string[];
  status: AuthAccountStatus | null;
  lifecycle: AuthLifecycle;
  identity: AuthIdentity;
  restriction: AuthRestriction | null;
  isAuthenticated: boolean;
  /** Compatibility projection for the existing ACCOUNT_NOT_ACTIVE surface. */
  suspended: boolean;
  /** True while user-service is provisioning the post-registration profile. */
  provisioning: boolean;
  /**
   * True until a public entry settles, or a protected or public-restore entry (#811) completes SDK
   * restoration. A protected route waits for it; a public-restore page renders at once and offers
   * neither sign-in nor the app meanwhile (`usePublicAuthState`).
   */
  bootstrapPending: boolean;
  /**
   * True while the page load's restore waits to be retried after a transient failure
   * (offline, timeout, 5xx, 429): the refresh cookie may still hold the session (#720), or while
   * it has run longer than 5 s. A public-restore entry's retries end after a few attempts.
   * Whatever settles the bootstrap ends it.
   */
  restorePending: boolean;
  /** Whether the waiting restore failed (it is retried), rather than only being slow. */
  restoreFailed: boolean;
  /**
   * True once this tab's session was ended from elsewhere: the server refused its refresh, or
   * another tab signed out. The sign-in page says so, once: a session starting, a sign-out here or
   * that page having shown it ends it.
   */
  sessionEndedElsewhere: boolean;
  /**
   * True once this tab's session ended because the server refused to renew it for a reason other
   * than the account (D-P15). The sign-in page says the session could not be renewed, once, and it
   * ends as `sessionEndedElsewhere` does.
   */
  sessionRenewalRefused: boolean;
  /**
   * True once this tab signed out because another account signed in on this browser (#767), until
   * a session starts here again. Meanwhile the tab refreshes nothing, and the sign-in page says
   * why (#778).
   */
  signedOutForAnotherAccount: boolean;
  /** Monotonic generation that prevents a late refresh from restoring a cleared session. */
  sessionEpoch: number;
  setSession: (accessToken: string, user: User) => void;
  restoreSession: (sessionEpoch: number, accessToken: string, user: User) => boolean;
  /**
   * Ends this tab's session. An ending session takes the browser's pending registration profile
   * along, whoever owns it. With `forAnotherAccount`, the session ends because another account
   * signed in on this browser (#767): only the ended account's profile goes, since the record may
   * be the other account's, and `signedOutForAnotherAccount` says so (#778). A later sign-out keeps
   * that flag: only a session starting ends it. With `browserMayHoldAnotherAccount`, a sign-out does
   * not know yet whether another account has signed in: only the ended account's profile goes as well.
   */
  clearSession: (options?: {
    readonly forAnotherAccount?: boolean;
    readonly browserMayHoldAnotherAccount?: boolean;
    readonly endedElsewhere?: boolean;
    readonly renewalRefused?: boolean;
  }) => boolean;
  setUser: (user: User) => void;
  markAccountRestricted: (restriction: AuthRestriction) => void;
  markSuspended: () => void;
  beginProvisioning: () => void;
  endProvisioning: () => void;
  endBootstrap: () => void;
  markRestorePending: (failed?: boolean) => void;
  /**
   * The sign-in page has shown `sessionEndedElsewhere` or `sessionRenewalRefused`: a later visit
   * does not repeat it.
   */
  sessionEndNoticeShown: () => void;
}

export interface AuthStore extends StoreApi<AuthState> {
  subscribeIdentityChanges(listener: (change: AuthIdentityChange) => void): () => void;
}

type IdentityTransitionFields = Partial<AuthState> & Pick<AuthState, 'identity'>;

const ANONYMOUS_IDENTITY: AnonymousIdentity = Object.freeze({
  state: 'anonymous',
  userId: null,
  roles: Object.freeze([]) as readonly [],
  accountStatus: null,
  restriction: null,
});

function accountStatus(user: User): AuthAccountStatus {
  return user.status as AuthAccountStatus;
}

function sessionIdentity(
  state: SessionIdentity['state'],
  user: User,
): SessionIdentity {
  return Object.freeze({
    state,
    userId: user.id,
    roles: Object.freeze([...user.roles]),
    accountStatus: accountStatus(user),
    restriction: null,
  });
}

function restrictedIdentity(
  restriction: AuthRestriction,
  user: User | null,
): RestrictedIdentity {
  return Object.freeze({
    state: 'account-restricted',
    userId: user?.id ?? null,
    roles: Object.freeze([...(user?.roles ?? [])]),
    accountStatus: user ? accountStatus(user) : null,
    restriction,
  });
}

function restrictedForUser(user: User): AuthRestriction | null {
  if (accountStatus(user) === 'ACTIVE') {
    return null;
  }
  return accountStatus(user) === 'PENDING_VERIFICATION'
    ? 'ACCOUNT_NOT_VERIFIED'
    : 'ACCOUNT_NOT_ACTIVE';
}

function sessionFields(
  accessToken: string,
  user: User,
  lifecycle: 'authenticated' | 'provisioning' = 'authenticated',
): IdentityTransitionFields {
  const restriction = restrictedForUser(user);
  if (restriction) {
    return {
      accessToken,
      user,
      roles: [...user.roles],
      status: accountStatus(user),
      lifecycle: 'account-restricted',
      identity: restrictedIdentity(restriction, user),
      restriction,
      isAuthenticated: false,
      suspended: restriction === 'ACCOUNT_NOT_ACTIVE',
      provisioning: false,
      bootstrapPending: false,
      restorePending: false,
      signedOutForAnotherAccount: false,
    };
  }

  return {
    accessToken,
    user,
    roles: [...user.roles],
    status: accountStatus(user),
    lifecycle,
    identity: sessionIdentity(lifecycle, user),
    restriction: null,
    isAuthenticated: true,
    suspended: false,
    provisioning: lifecycle === 'provisioning',
    bootstrapPending: false,
    restorePending: false,
    signedOutForAnotherAccount: false,
    sessionEndedElsewhere: false,
    sessionRenewalRefused: false,
  };
}

function settledFields(state: AuthState): IdentityTransitionFields {
  if (state.restriction) {
    return {
      lifecycle: 'account-restricted',
      identity: restrictedIdentity(state.restriction, state.user),
      isAuthenticated: false,
      suspended: state.restriction === 'ACCOUNT_NOT_ACTIVE',
      provisioning: false,
      bootstrapPending: false,
      restorePending: false,
    };
  }

  if (state.accessToken && state.user) {
    return sessionFields(
      state.accessToken,
      state.user,
      state.provisioning ? 'provisioning' : 'authenticated',
    );
  }

  return {
    lifecycle: 'anonymous',
    identity: ANONYMOUS_IDENTITY,
    restriction: null,
    isAuthenticated: false,
    suspended: false,
    provisioning: false,
    bootstrapPending: false,
    restorePending: false,
  };
}

function identitiesEqual(left: AuthIdentity, right: AuthIdentity): boolean {
  const leftRoles = [...left.roles].sort();
  const rightRoles = [...right.roles].sort();
  return (
    left.state === right.state &&
    left.userId === right.userId &&
    left.accountStatus === right.accountStatus &&
    left.restriction === right.restriction &&
    leftRoles.length === rightRoles.length &&
    leftRoles.every((role, index) => role === rightRoles[index])
  );
}

/**
 * The session generation is the single stale-result contract for authentication work.
 * Full session replacement and explicit invalidation always advance it; derived identity
 * transitions advance it only when their security-relevant identity fields change.
 */
function withSessionGeneration(
  state: AuthState,
  fields: IdentityTransitionFields,
  forceReplacement = false,
): IdentityTransitionFields {
  if (forceReplacement || !identitiesEqual(state.identity, fields.identity)) {
    return {
      ...fields,
      sessionEpoch: state.sessionEpoch + 1,
    };
  }
  return fields;
}

/** Creates all mutable authentication state for one application runtime. */
export function createAuthStore(): AuthStore {
  const store = createStore<AuthState>()((set) => ({
    accessToken: null,
    user: null,
    roles: [],
    status: null,
    lifecycle: 'bootstrapping',
    identity: ANONYMOUS_IDENTITY,
    restriction: null,
    isAuthenticated: false,
    suspended: false,
    provisioning: false,
    bootstrapPending: true,
    restorePending: false,
    restoreFailed: false,
    sessionEndedElsewhere: false,
    sessionRenewalRefused: false,
    signedOutForAnotherAccount: false,
    sessionEpoch: 0,

    setSession(accessToken, user) {
      set((state) =>
        withSessionGeneration(state, sessionFields(accessToken, user), true),
      );
    },

    restoreSession(expectedSessionEpoch, accessToken, user) {
      let restored = false;
      set((state) => {
        if (state.sessionEpoch !== expectedSessionEpoch) {
          return state;
        }
        restored = true;
        return withSessionGeneration(state, sessionFields(accessToken, user));
      });
      return restored;
    },

    clearSession({
      forAnotherAccount = false,
      browserMayHoldAnotherAccount = false,
      endedElsewhere = false,
      renewalRefused = false,
    } = {}) {
      let cleared = false;
      let sessionEnded = false;
      let endedUserId: string | null = null;
      set((state) => {
        const alreadyAnonymous =
          state.lifecycle === 'anonymous' &&
          !state.bootstrapPending &&
          !state.accessToken &&
          !state.user &&
          !state.restriction;
        if (alreadyAnonymous) {
          return state;
        }

        cleared = true;
        sessionEnded = Boolean(state.accessToken || state.user);
        endedUserId = state.user?.id ?? null;
        return withSessionGeneration(
          state,
          {
            accessToken: null,
            user: null,
            roles: [],
            status: null,
            lifecycle: 'anonymous',
            identity: ANONYMOUS_IDENTITY,
            restriction: null,
            isAuthenticated: false,
            suspended: false,
            provisioning: false,
            bootstrapPending: false,
            restorePending: false,
            // Only a session starting ends it, not a later sign-out (#778).
            signedOutForAnotherAccount: forAnotherAccount || state.signedOutForAnotherAccount,
            sessionEndedElsewhere: sessionEnded ? endedElsewhere : state.sessionEndedElsewhere,
            sessionRenewalRefused: sessionEnded ? renewalRefused : state.sessionRenewalRefused,
          },
          true,
        );
      });

      if (cleared) {
        // Remove credentials left by pre-memory-only Web builds. Active credentials
        // are owned by the runtime token adapter and are never written here.
        // Blocked or missing storage holds none, and must not stop a sign-out before its request.
        try {
          localStorage.removeItem('parkio.accessToken');
          localStorage.removeItem('parkio.refreshToken');
        } catch {
          // ignore
        }
        // The pending registration profile is shared by this browser's tabs. Only an ending
        // session takes it along; an anonymous tab whose bootstrap found no session leaves it
        // for the account that registered it (#688).
        if (sessionEnded) {
          if ((forAnotherAccount || browserMayHoldAnotherAccount) && endedUserId !== null) {
            clearPendingProfileOf(endedUserId);
          } else {
            clearPendingProfile();
          }
        }
      }
      return cleared;
    },

    setUser(user) {
      set((state) => {
        if (!state.accessToken) {
          return {
            user,
            roles: [...user.roles],
            status: accountStatus(user),
          };
        }
        if (state.lifecycle === 'account-restricted' && state.restriction) {
          return withSessionGeneration(state, {
            user,
            roles: [...user.roles],
            status: accountStatus(user),
            identity: restrictedIdentity(state.restriction, user),
          });
        }
        return withSessionGeneration(
          state,
          sessionFields(
            state.accessToken,
            user,
            state.provisioning ? 'provisioning' : 'authenticated',
          ),
        );
      });
    },

    markAccountRestricted(restriction) {
      set((state) => {
        if (state.provisioning) {
          return state;
        }
        return withSessionGeneration(state, {
          lifecycle: 'account-restricted',
          identity: restrictedIdentity(restriction, state.user),
          restriction,
          isAuthenticated: false,
          suspended: restriction === 'ACCOUNT_NOT_ACTIVE',
          provisioning: false,
          bootstrapPending: false,
          restorePending: false,
        });
      });
    },

    markSuspended() {
      set((state) => {
        if (state.provisioning) {
          return state;
        }
        return withSessionGeneration(state, {
          lifecycle: 'account-restricted',
          identity: restrictedIdentity('ACCOUNT_NOT_ACTIVE', state.user),
          restriction: 'ACCOUNT_NOT_ACTIVE',
          isAuthenticated: false,
          suspended: true,
          provisioning: false,
          bootstrapPending: false,
          restorePending: false,
        });
      });
    },

    beginProvisioning() {
      set((state) => {
        if (!state.accessToken || !state.user) {
          return state;
        }
        return withSessionGeneration(
          state,
          sessionFields(state.accessToken, state.user, 'provisioning'),
        );
      });
    },

    endProvisioning() {
      set((state) =>
        withSessionGeneration(
          state,
          settledFields({ ...state, provisioning: false }),
        ),
      );
    },

    sessionEndNoticeShown() {
      set((state) =>
        state.sessionEndedElsewhere || state.sessionRenewalRefused
          ? { sessionEndedElsewhere: false, sessionRenewalRefused: false }
          : state,
      );
    },

    endBootstrap() {
      set((state) => {
        if (!state.bootstrapPending && state.lifecycle !== 'bootstrapping') {
          return state;
        }
        return withSessionGeneration(state, settledFields(state));
      });
    },

    markRestorePending(failed = false) {
      set((state) =>
        state.bootstrapPending && (!state.restorePending || (failed && !state.restoreFailed))
          ? { restorePending: true, restoreFailed: state.restoreFailed || failed }
          : state,
      );
    },
  })) as AuthStore;

  store.subscribeIdentityChanges = (listener) =>
    store.subscribe((state, previousState) => {
      if (!identitiesEqual(state.identity, previousState.identity)) {
        listener({
          previous: previousState.identity,
          current: state.identity,
          sessionEpoch: state.sessionEpoch,
        });
      }
    });

  return store;
}
