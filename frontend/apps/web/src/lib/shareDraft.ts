import type { AuthStore } from '@/auth/auth-store';

/**
 * The share form's details over an ended session (D-P19). When the server ends the session while
 * someone fills the form, what they typed waits here for their return. It is kept in this tab's own
 * storage, which the browser empties when the tab closes, and never holds the photo.
 *
 * It belongs to the account that wrote it: {@link guardShareDraft} removes it when another account
 * signs in, and when its own presses "Sign out" or "Sign out of all devices" in whichever tab.
 */
const SHARE_DRAFT_KEY = 'parkio.shareDraft';

/** Set by auth/session for a sign-out in any tab, until the server confirms it or an account signs in. */
const SIGN_OUT_PENDING_KEY = 'parkio.signOutPending';

/**
 * Set and removed at once by {@link tellSignedOutEverywhere}. A key of its own: the other tabs answer
 * the one above by revoking the browser's session, which can be another account's by now.
 */
const SIGNED_OUT_EVERYWHERE_KEY = 'parkio.signedOutEverywhere';

/** This tab's account pressed "Sign out" in another tab since an account last signed in here. */
let signedOutInAnotherTab = false;

/** The account given to {@link tellSignedOutEverywhere} in this tab, until an account signs in. */
let signedOutEverywhere: string | undefined;

/**
 * Whether this says that `account` pressed a sign-out. Under both keys its second word names the account,
 * if it is known. One that starts with `ended:` says only that the server had ended the account's
 * sessions, after a password change for example; "Sign out of all devices" has the key above.
 */
const canBeOf = (signOut: string, account: string | undefined) =>
  !signOut.startsWith('ended:') && (signOut.split(' ')[1] ?? account) === account;

/** The session ended because `account` pressed "Sign out": to this tab it looks as if the server had ended it. */
export function signOutPressed(account: string | undefined): boolean {
  if (signedOutInAnotherTab) return true;
  try {
    const pending = window.localStorage.getItem(SIGN_OUT_PENDING_KEY);
    return pending !== null && canBeOf(pending, account);
  } catch {
    return false;
  }
}

/** The account signs out of all devices: drops its details here, and tells the other tabs to do so. */
export function tellSignedOutEverywhere(accountId: string): void {
  signedOutEverywhere = accountId;
  dropShareDraft();
  try {
    window.localStorage.setItem(SIGNED_OUT_EVERYWHERE_KEY, `- ${accountId}`);
    window.localStorage.removeItem(SIGNED_OUT_EVERYWHERE_KEY);
  } catch {
    // Storage blocked: the other tabs take it for a session the server ended.
  }
}

interface KeptShareDraft {
  owner: string;
  draft: unknown;
}

function read(): KeptShareDraft | null {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(SHARE_DRAFT_KEY) ?? 'null') as KeptShareDraft | null;
    return typeof kept?.owner === 'string' ? kept : null;
  } catch {
    // Storage blocked, or not written by this app: there is no draft.
    return null;
  }
}

export function keepShareDraft(owner: string, draft: unknown): void {
  if (signedOutEverywhere === owner || signOutPressed(owner)) return;
  try {
    window.sessionStorage.setItem(SHARE_DRAFT_KEY, JSON.stringify({ owner, draft } satisfies KeptShareDraft));
  } catch {
    // Storage blocked or full: the details are lost with the session, as they were before.
  }
}

/** What {@link keepShareDraft} was given for this account, or null. */
export function keptShareDraft(owner: string | undefined): unknown {
  const kept = read();
  return kept && kept.owner === owner ? kept.draft : null;
}

export function dropShareDraft(): void {
  try {
    window.sessionStorage.removeItem(SHARE_DRAFT_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** Removes the details once they are nobody's to find again; returns how to stop. */
export function guardShareDraft(authStore: AuthStore): () => void {
  const unsubscribe = authStore.subscribe((state, previous) => {
    if (state.user) {
      if (state.user.id === previous.user?.id) return;
      signedOutInAnotherTab = false;
      signedOutEverywhere = undefined;
      if (read()?.owner !== state.user.id) dropShareDraft();
      return;
    }
    const endedByServer = state.sessionEndedElsewhere || state.sessionRenewalRefused;
    if ((previous.user && !endedByServer) || signOutPressed(read()?.owner)) dropShareDraft();
  });
  // A tab that slept hears of a sign-out late: maybe after the server confirmed it, and before or
  // after its own session ends.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== SIGN_OUT_PENDING_KEY && event.key !== SIGNED_OUT_EVERYWHERE_KEY) return;
    if (event.newValue === null || !canBeOf(event.newValue, authStore.getState().user?.id ?? read()?.owner)) return;
    signedOutInAnotherTab = true;
    dropShareDraft();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    unsubscribe();
    window.removeEventListener('storage', onStorage);
    signedOutInAnotherTab = false;
    signedOutEverywhere = undefined;
  };
}
