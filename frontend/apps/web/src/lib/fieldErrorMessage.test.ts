import { describe, expect, it } from 'vitest';
import { createProfileUpdateSchema, preferencesUpdateSchema } from '@parkio/validation';
import i18n from '@/i18n';
import { withLocale } from '@/test/utils';
import { TRANSLATED_ERROR, fieldErrorMessage } from './fieldErrorMessage';

/** The issue the resolver would hand to the form for `field`. */
function issueOf(result: { success: boolean; error?: { issues: { code: string; message: string; path: (string | number)[] }[] } }, field: string) {
  const issue = result.error?.issues.find((candidate) => candidate.path[0] === field);
  if (!issue) throw new Error(`no issue for ${field}`);
  return { type: issue.code, message: issue.message };
}

describe('fieldErrorMessage', () => {
  it('describes a too long phone number in Turkish, never with the schema\'s English text', async () => {
    await withLocale('tr');
    const error = issueOf(
      createProfileUpdateSchema('Ada').safeParse({ displayName: 'Ada', phoneNumber: '1'.repeat(33), city: '' }),
      'phoneNumber',
    );

    const message = fieldErrorMessage(i18n.t, error, { label: 'Telefon numarası', max: 32 });

    expect(message).toBe('Telefon numarası: en fazla 32 karakter olabilir.');
    expect(message).not.toContain(error.message);
  });

  it('explains number limits and a value that is not a whole number', async () => {
    await withLocale('en');
    const rules = { label: 'Radius in meters', kind: 'number' as const, min: 100, max: 50_000 };
    const parse = (value: unknown) =>
      preferencesUpdateSchema.safeParse({ preferredRadiusMeters: value, notificationsEnabled: true });

    expect(fieldErrorMessage(i18n.t, issueOf(parse(50), 'preferredRadiusMeters'), rules)).toBe(
      'Radius in meters: at least 100.',
    );
    expect(fieldErrorMessage(i18n.t, issueOf(parse(1500.5), 'preferredRadiusMeters'), rules)).toBe(
      'Radius in meters: enter a whole number.',
    );
  });

  it('uses the field\'s own key for an issue it names, and a translated fallback for the rest', async () => {
    await withLocale('en');
    const error = issueOf(
      createProfileUpdateSchema('Ada').safeParse({ displayName: 'A', phoneNumber: '', city: '' }),
      'displayName',
    );

    expect(
      fieldErrorMessage(i18n.t, error, {
        label: 'Display name',
        issues: { too_small: 'validation:displayName.min' },
      }),
    ).toBe('Enter your name (at least 2 characters)');
    expect(fieldErrorMessage(i18n.t, error, { label: 'Display name' })).toBe(
      'Display name: check this value.',
    );
  });

  it('shows a message the page translated itself as it is', () => {
    expect(
      fieldErrorMessage(i18n.t, { type: TRANSLATED_ERROR, message: 'Already translated.' }, { label: 'X' }),
    ).toBe('Already translated.');
    expect(fieldErrorMessage(i18n.t, undefined, { label: 'X' })).toBeUndefined();
  });
});
