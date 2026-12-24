import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { withLocale } from '@/test/utils';
import { createRegisterProfileSchema, createResetPasswordSchema } from './localized-schemas';

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

function firstMessages(result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) {
  const byField = new Map<string, string>();
  for (const issue of result.error?.issues ?? []) {
    const field = String(issue.path[0]);
    if (!byField.has(field)) byField.set(field, issue.message);
  }
  return byField;
}

const valid = {
  displayName: 'Test Driver',
  email: 'driver@example.test',
  password: 'SaferPass123',
  confirmPassword: 'SaferPass123',
  termsAccepted: true,
};

describe('localized auth schemas', () => {
  it('says in Turkish why an over-long e-mail and password are refused', async () => {
    await withLocale('tr');
    const longPassword = `Aa1${'b'.repeat(98)}`;
    const result = createRegisterProfileSchema(t).safeParse({
      ...valid,
      email: `${'a'.repeat(250)}@example.test`,
      password: longPassword,
      confirmPassword: longPassword,
    });

    const messages = firstMessages(result);
    expect(messages.get('email')).toBe('E-posta en fazla 255 karakter olabilir');
    expect(messages.get('password')).toBe(i18n.t('validation:password.maxBytes'));
    expect([...messages.values()].join(' ')).not.toMatch(/String must contain/);
  });

  // The server's rule (`isValidDisplayName`): Java's strip() keeps a no-break space that trim() drops.
  it.each([
    ['A', 'Enter your name (at least 2 characters)'],
    ['\u3000A\u3000', 'Enter your name (at least 2 characters)'],
    ['a'.repeat(51), 'Name must be 50 characters or fewer'],
    ['Ada\u0007', 'Display name: check this value.'],
    ['Ada\t', 'Display name: check this value.'],
  ])('refuses the display name %j as the server does, and says why', async (displayName, message) => {
    await withLocale('en');
    const result = createRegisterProfileSchema(t).safeParse({ ...valid, displayName });

    expect(firstMessages(result)).toEqual(new Map([['displayName', message]]));
  });

  it.each([
    ['  Ada  ', 'Ada'],
    ['\u00A0A', '\u00A0A'],
    [`  ${'a'.repeat(50)}  `, 'a'.repeat(50)],
  ])('takes the display name %j and gives it as the server stores it', async (displayName, stored) => {
    await withLocale('en');

    expect(createRegisterProfileSchema(t).parse({ ...valid, displayName }).displayName).toBe(stored);
  });

  it('has no phone number, which registration does not ask for', () => {
    expect(createRegisterProfileSchema(t).parse({ ...valid, phoneNumber: '0555' })).not.toHaveProperty('phoneNumber');
  });

  it('names a common password as the reason, not the character rules', async () => {
    await withLocale('en');
    const result = createResetPasswordSchema(t).safeParse({
      password: 'Password1234',
      confirmPassword: 'Password1234',
    });

    expect(firstMessages(result).get('password')).toBe(
      'This password is too common. Choose another one.',
    );
  });

  it('keeps the character rules message for a password that misses them', async () => {
    await withLocale('en');
    const result = createResetPasswordSchema(t).safeParse({
      password: 'saferpass123',
      confirmPassword: 'saferpass123',
    });

    expect(firstMessages(result).get('password')).toBe(i18n.t('validation:password.strong'));
  });
});
