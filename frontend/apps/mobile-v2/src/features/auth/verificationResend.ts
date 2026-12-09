/**
 * auth-service sends at most one verification link per address in its cooldown and answers a
 * request inside it with the same 202 as a sent one (so that it reveals no account). The app waits
 * at least this long before it offers another resend. A copy of the server's default:
 * `parkio.security.email-verification.resend-cooldown` in
 * `services/auth-service/src/main/resources/application.yml` (env
 * `PARKIO_EMAIL_VERIFICATION_RESEND_COOLDOWN`, PT5M). Raise it here if the server's is raised.
 */
const VERIFICATION_RESEND_COOLDOWN_MS = 5 * 60_000;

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

/** At sign-out, with the remembered address. */
export function forgetVerificationResends(): void {
  lastRequestAt.clear();
}
