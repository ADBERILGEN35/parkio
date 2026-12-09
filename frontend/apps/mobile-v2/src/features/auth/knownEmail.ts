/**
 * The address last submitted on an auth form, so that the next one (sign-in after registration,
 * reset or a resend) does not ask for it again. In memory only, never part of a link, and forgotten
 * at sign-out so that the next person on a shared phone does not see it.
 */
let known = '';

export function rememberAuthEmail(email: string): void {
  const value = email.trim();
  if (value) known = value;
}

export function knownAuthEmail(): string {
  return known;
}

export function forgetAuthEmail(): void {
  known = '';
}
