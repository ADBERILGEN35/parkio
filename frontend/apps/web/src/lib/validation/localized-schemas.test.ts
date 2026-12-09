import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { withLocale } from '@/test/utils';
import { createRegisterProfileSchema, createResetPasswordSchema } from './localized-schemas';

const t = (key: string) => i18n.t(key);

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
  phoneNumber: '',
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
