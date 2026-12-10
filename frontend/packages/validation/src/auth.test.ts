import { describe, expect, it } from 'vitest';
import {
  loginSchema,
  PASSWORD_MAX_BYTES,
  passwordRequirementState,
  registerProfileSchema,
  registerSchema,
  utf8ByteLength,
  type RegisterProfileFormValues,
} from './auth';

describe('loginSchema', () => {
  it('accepts a valid email and password', () => {
    expect(loginSchema.safeParse({ email: 'a@b.com', password: 'x' }).success).toBe(true);
  });

  it('rejects an invalid email', () => {
    expect(loginSchema.safeParse({ email: 'not-an-email', password: 'x' }).success).toBe(false);
  });

  it('rejects an empty password', () => {
    expect(loginSchema.safeParse({ email: 'a@b.com', password: '' }).success).toBe(false);
  });
});

describe('registerSchema', () => {
  it('accepts a valid email and strong password', () => {
    expect(registerSchema.safeParse({ email: 'a@b.com', password: 'SaferPass123' }).success).toBe(
      true,
    );
  });

  it('rejects passwords shorter than 12 characters', () => {
    expect(registerSchema.safeParse({ email: 'a@b.com', password: 'Short123' }).success).toBe(
      false,
    );
  });

  it('rejects passwords missing required character classes', () => {
    expect(registerSchema.safeParse({ email: 'a@b.com', password: 'lowercase1234' }).success).toBe(
      false,
    );
    expect(registerSchema.safeParse({ email: 'a@b.com', password: 'UPPERCASE1234' }).success).toBe(
      false,
    );
    expect(registerSchema.safeParse({ email: 'a@b.com', password: 'NoDigitsHere' }).success).toBe(
      false,
    );
  });

  it('rejects common weak passwords', () => {
    expect(registerSchema.safeParse({ email: 'a@b.com', password: 'Password12345' }).success).toBe(
      false,
    );
  });

  it('rejects passwords longer than 100 characters', () => {
    expect(
      registerSchema.safeParse({ email: 'a@b.com', password: 'p'.repeat(101) }).success,
    ).toBe(false);
  });

  it('rejects an invalid email', () => {
    expect(registerSchema.safeParse({ email: 'nope', password: 'SaferPass123' }).success).toBe(
      false,
    );
  });
});

describe('registerProfileSchema', () => {
  const valid = {
    displayName: 'Ada Lovelace',
    email: 'a@b.com',
    password: 'SaferPass123',
    confirmPassword: 'SaferPass123',
    termsAccepted: true,
  };

  it('accepts a fully valid form', () => {
    expect(registerProfileSchema.safeParse(valid).success).toBe(true);
  });

  it('asks for no phone number (D-D5): a stray one is neither checked nor kept', () => {
    const result = registerProfileSchema.safeParse({ ...valid, phoneNumber: '1'.repeat(33) });

    expect(result.success).toBe(true);
    expect(result.success && 'phoneNumber' in result.data).toBe(false);
    // The form values carry no phone field at all.
    const phoneIsAField: 'phoneNumber' extends keyof RegisterProfileFormValues ? true : false = false;
    expect(phoneIsAField).toBe(false);
  });

  it('requires a display name of at least 2 characters', () => {
    expect(registerProfileSchema.safeParse({ ...valid, displayName: 'A' }).success).toBe(false);
  });

  it('checks the display name with the server rule (C22) and keeps it as the server stores it', () => {
    for (const displayName of ['Ada\n', '\tAda', 'A\u0000da', 'a'.repeat(51), '\u3000A\u3000']) {
      expect(registerProfileSchema.safeParse({ ...valid, displayName }).success).toBe(false);
    }
    const kept = registerProfileSchema.safeParse({ ...valid, displayName: '\u00A0Ada\u00A0' });
    expect(kept.success && kept.data.displayName).toBe('\u00A0Ada\u00A0');
    const stripped = registerProfileSchema.safeParse({ ...valid, displayName: '\u3000 Ada ' });
    expect(stripped.success && stripped.data.displayName).toBe('Ada');
  });

  it('says why a display name is refused', () => {
    const messageFor = (displayName: string) => {
      const result = registerProfileSchema.safeParse({ ...valid, displayName });
      return result.success ? null : result.error.issues.find((issue) => issue.path[0] === 'displayName')?.message;
    };

    expect(messageFor('Ada\n')).toBe('Name must not contain control characters');
    expect(messageFor(' A ')).toBe('Enter your name (at least 2 characters)');
    expect(messageFor('a'.repeat(51))).toBe('Name must be 50 characters or fewer');
  });

  it('rejects mismatched passwords', () => {
    expect(
      registerProfileSchema.safeParse({ ...valid, confirmPassword: 'different1' }).success,
    ).toBe(false);
  });

  it('requires the terms to be accepted', () => {
    expect(registerProfileSchema.safeParse({ ...valid, termsAccepted: false }).success).toBe(false);
  });

});

describe('password byte limit (CL-F36)', () => {
  const seventyTwoBytes = `Aa1${'ş'.repeat(34)}x`;
  const seventyThreeBytes = `Aa1${'ş'.repeat(35)}`;

  it('counts UTF-8 bytes per code point', () => {
    expect(utf8ByteLength('abc')).toBe(3);
    expect(utf8ByteLength('ş')).toBe(2);
    expect(utf8ByteLength('€')).toBe(3);
    expect(utf8ByteLength('😀')).toBe(4);
    expect(utf8ByteLength(seventyTwoBytes)).toBe(PASSWORD_MAX_BYTES);
    expect(utf8ByteLength(seventyThreeBytes)).toBe(PASSWORD_MAX_BYTES + 1);
  });

  it('accepts a 72-byte password and rejects 73 bytes even under 100 characters', () => {
    expect(seventyThreeBytes.length).toBeLessThan(100);
    expect(registerSchema.safeParse({ email: 'a@b.com', password: seventyTwoBytes }).success).toBe(true);

    const result = registerSchema.safeParse({ email: 'a@b.com', password: seventyThreeBytes });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toContain(
      'Password must be at most 72 bytes; letters such as ş or ğ count as two',
    );
  });
});

describe('password letter case rules', () => {
  it('counts Turkish capital and small letters', () => {
    for (const upper of ['İ', 'Ş', 'Ğ', 'Ü', 'Ö', 'Ç']) {
      expect(passwordRequirementState(`${upper}123456789012`).uppercase).toBe(true);
    }
    for (const lower of ['ı', 'ş', 'ğ', 'ü', 'ö', 'ç']) {
      expect(passwordRequirementState(`${lower}123456789012`).lowercase).toBe(true);
    }
  });

  it('accepts a password whose only capital is a Turkish letter', () => {
    expect(registerSchema.safeParse({ email: 'a@b.com', password: 'İzmir35parkio' }).success).toBe(
      true,
    );
    expect(
      registerSchema.safeParse({ email: 'a@b.com', password: 'ÖĞÜŞÇİöğüşçı1234' }).success,
    ).toBe(true);
  });

  it('still requires a letter of each case', () => {
    const state = passwordRequirementState('ışık12345678');
    expect(state.lowercase).toBe(true);
    expect(state.uppercase).toBe(false);
    expect(passwordRequirementState('123456789012').lowercase).toBe(false);
  });
});
