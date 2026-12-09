import type { RegisterProfileFormValues } from '@parkio/validation';
import type { AuthStore } from '@/auth/auth-store';

export type RegisterDraft = Pick<RegisterProfileFormValues, 'displayName' | 'email' | 'phoneNumber'>;

interface KeptDraft {
  /** The history entry the registration was sent from. */
  readonly entry: string;
  readonly values: RegisterDraft;
  readonly stopWatching: () => void;
}

/**
 * What a registration sent, kept in page memory only (never storage, never the password) for the
 * history entry it was sent from: Back from "check your e-mail" fills the form in again, so a
 * mistyped address can be corrected. One per app runtime, keyed by its auth store.
 *
 * It goes as soon as it can no longer be the visitor's correction: any session change (a sign-in,
 * a sign-out, a session ended elsewhere), the registration flow completing (the address is
 * verified), or the next visit to the register page.
 */
const keptDrafts = new WeakMap<AuthStore, KeptDraft>();

export function keepRegisterDraft(authStore: AuthStore, entry: string, values: RegisterDraft): void {
  forgetRegisterDraft(authStore);
  const stopWatching = authStore.subscribe((state, previous) => {
    if (state.sessionEpoch !== previous.sessionEpoch || state.lifecycle !== previous.lifecycle) {
      forgetRegisterDraft(authStore);
    }
  });
  keptDrafts.set(authStore, { entry, values, stopWatching });
}

/** The draft kept for this history entry, if any. */
export function registerDraftFor(authStore: AuthStore, entry: string): RegisterDraft | null {
  const kept = keptDrafts.get(authStore);
  return kept?.entry === entry ? kept.values : null;
}

export function forgetRegisterDraft(authStore: AuthStore): void {
  const kept = keptDrafts.get(authStore);
  if (!kept) return;
  keptDrafts.delete(authStore);
  kept.stopWatching();
}
