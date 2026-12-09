/**
 * auth-service sends at most one verification link per address in this window and answers a
 * request inside it with the same 202 as a sent one (so that it reveals no account). A copy of the
 * server's default (`parkio.security.email-verification.resend-cooldown`, PT5M): the app waits at
 * least as long before it offers another resend.
 */
export const VERIFICATION_RESEND_COOLDOWN_MINUTES = 5;
const VERIFICATION_RESEND_COOLDOWN_MS = VERIFICATION_RESEND_COOLDOWN_MINUTES * 60_000;

/** Kept in memory only: an address is not worth storing on the device for this. */
const lastRequestAt = new Map<string, number>();

function key(email: string): string {
  return email.trim().toLowerCase();
}

export function recordVerificationResend(email: string, now = Date.now()): void {
  lastRequestAt.set(key(email), now);
}

/** Whole seconds until the server would send another link for this address; 0 when it would. */
export function verificationResendWaitSeconds(email: string, now = Date.now()): number {
  const last = lastRequestAt.get(key(email));
  if (last === undefined) return 0;
  return Math.max(0, Math.ceil((last + VERIFICATION_RESEND_COOLDOWN_MS - now) / 1000));
}

export function resetVerificationResendsForTests(): void {
  lastRequestAt.clear();
}
