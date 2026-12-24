import type { ParkioSdk } from '@/app/sdk';

type AuthApi = ParkioSdk['authApi'];
type MailKind = 'verification' | 'password';

/** `resend-cooldown` and `request-cooldown` in auth-service's application.yml. */
const PAUSE_MS = 5 * 60_000;

/**
 * auth-service sends one e-mail of a kind to an address in five minutes, and answers a request
 * inside that pause like a sent one, so that nobody learns which addresses have an account. Only
 * this page can tell the visitor that nothing goes out, so it remembers what was asked for: in page
 * memory only, one list per app runtime.
 */
const askedAt = new WeakMap<AuthApi, Map<string, number>>();

const keyOf = (kind: MailKind, email: string) => `${kind} ${email.trim().toLowerCase()}`;

/** Notes that the server has just accepted a request for this address. */
export function startMailPause(authApi: AuthApi, kind: MailKind, email: string): void {
  const asked = askedAt.get(authApi) ?? new Map<string, number>();
  asked.set(keyOf(kind, email), Date.now());
  askedAt.set(authApi, asked);
}

/** Seconds until another request for this address sends an e-mail again; 0 when it does now. */
export function mailPauseSeconds(authApi: AuthApi, kind: MailKind, email: string): number {
  const left = (askedAt.get(authApi)?.get(keyOf(kind, email)) ?? 0) + PAUSE_MS - Date.now();
  // More than the whole pause: the device's clock was set back and says nothing.
  return left > PAUSE_MS ? 0 : Math.max(0, Math.ceil(left / 1000));
}
