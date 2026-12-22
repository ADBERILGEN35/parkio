import type { AuthStore } from '@/auth/auth-store';

/**
 * The share form's details over an ended session (D-P19). When the server ends the session while
 * someone fills the form, what they typed waits here for their return. It is kept in this tab's own
 * storage, which the browser empties when the tab closes, and never holds the photo.
 *
 * It belongs to the account that wrote it: {@link guardShareDraft} removes it when another account
 * signs in, and on "Sign out" in whichever tab. "Sign out of all devices" elsewhere looks like a
 * session the server ended: then it waits for its own account, until the tab closes.
 */
const SHARE_DRAFT_KEY = 'parkio.shareDraft';

/** Set by auth/session for a sign-out pressed in any tab, until the server confirms it or an account signs in. */
const SIGN_OUT_PENDING_KEY = 'parkio.signOutPending';

/** A sign-out was pressed in another tab since an account last signed in here. */
let signedOutInAnotherTab = false;

/** The session ended because someone pressed "Sign out": to this tab it looks as if the server had ended it. */
function signOutPressed(): boolean {
  if (signedOutInAnotherTab) return true;
  try {
    return window.localStorage.getItem(SIGN_OUT_PENDING_KEY) !== null;
  } catch {
    return false;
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
  if (signOutPressed()) return;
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
      if (read()?.owner !== state.user.id) dropShareDraft();
      return;
    }
    const endedByServer = state.sessionEndedElsewhere || state.sessionRenewalRefused;
    if ((previous.user && !endedByServer) || signOutPressed()) dropShareDraft();
  });
  // A tab that slept hears of a sign-out late: maybe after the server confirmed it, and before or
  // after its own session ends.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== SIGN_OUT_PENDING_KEY || event.newValue === null) return;
    signedOutInAnotherTab = true;
    dropShareDraft();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    unsubscribe();
    window.removeEventListener('storage', onStorage);
    signedOutInAnotherTab = false;
  };
}
