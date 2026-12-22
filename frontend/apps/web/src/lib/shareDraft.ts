/**
 * The share form's details over an ended session (D-P19). When the server ends the session while
 * someone fills the form, what they typed waits here for their return. It is kept in this tab's own
 * storage, which the browser empties when the tab closes, and never holds the photo.
 *
 * It belongs to the account that wrote it: {@link dropShareDraftUnlessOf} runs whenever an account
 * signs in or out in this tab (app/runtime), so nobody else who signs in here can meet it.
 */
const SHARE_DRAFT_KEY = 'parkio.shareDraft';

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

export function dropShareDraftUnlessOf(owner: string): void {
  if (read()?.owner !== owner) dropShareDraft();
}
