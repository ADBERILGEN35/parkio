/**
 * The address last used on an auth screen, so that the next one (sign-in after registration, reset
 * or a resend) does not ask for it again. In memory only, and never part of a link.
 */
let known = '';

export function rememberAuthEmail(email: string): void {
  const value = email.trim();
  if (value) known = value;
}

export function knownAuthEmail(): string {
  return known;
}

export function forgetAuthEmailForTests(): void {
  known = '';
}
