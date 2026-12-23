import type { ParkioLocale } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { usersApi } from './api';
import { readJson, removeJson, writeJson } from './jsonStore';

/**
 * A language chosen on this phone that the account does not know yet: chosen before the sign-in, or
 * the request failed. Mails, pushes and many notifications are written in the account's language.
 * Only a choice made here is sent, never a mere difference.
 */
const UNSENT_KEY = 'locale-unsent';

interface UnsentLocale {
  readonly locale: ParkioLocale;
  /** Whose choice it is; null when nobody was signed in: then it is of who signs in next. */
  readonly userId: string | null;
}

let sending: Promise<void> | null = null;
/** The newest choice: one that was replaced while it waited is not sent any more. */
let latest: UnsentLocale | null = null;

function signedInUserId(): string | null {
  const { status, user } = useAuthStore.getState();
  return status === 'authenticated' && user ? user.id : null;
}

/** Remembers the choice and sends it, at once when somebody is signed in. Fails soft. */
export async function chooseAccountLocale(locale: ParkioLocale): Promise<void> {
  const choice: UnsentLocale = { locale, userId: signedInUserId() };
  latest = choice;
  await writeJson(UNSENT_KEY, choice);
  // A choice made while another is being sent follows it, so that the last one stays.
  while (sending) await sending;
  if (latest !== choice) return;
  await send(choice);
}

/** Sends the remembered choice, if there is one of the signed-in person. Call at start and sign-in. */
export function sendUnsentLocale(): Promise<void> {
  return send();
}

/** `choice`: just made, sent also when a full phone could not store it. */
function send(choice?: UnsentLocale): Promise<void> {
  sending ??= attempt(choice).finally(() => {
    sending = null;
  });
  return sending;
}

async function attempt(choice?: UnsentLocale): Promise<void> {
  const userId = signedInUserId();
  const unsent = choice ?? (await readJson<UnsentLocale>(UNSENT_KEY));
  if (!userId || !unsent || (unsent.userId !== null && unsent.userId !== userId)) return;
  // From here on it is this person's choice, also when the request fails.
  if (unsent.userId === null) await writeJson(UNSENT_KEY, { ...unsent, userId });
  try {
    await usersApi.updateMyPreferences({ preferredLocale: unsent.locale });
  } catch {
    // Tried again at the next start or return to the app.
    return;
  }
  const current = await readJson<UnsentLocale>(UNSENT_KEY);
  if (current?.locale === unsent.locale && current.userId === userId) await removeJson(UNSENT_KEY);
}
