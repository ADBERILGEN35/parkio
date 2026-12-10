import { describe, expect, it } from 'vitest';
import { apiErrorSchema } from '../api-error';
import {
  apiErrorFixture,
  nativeAuthResponseFixture,
  pendingVerificationAuthResponseFixture,
  webAuthResponseFixture,
} from './contract-fixtures';
import {
  appealSessionRequestSchema,
  authResponseSchema,
  loginRequestSchema,
  logoutRequestSchema,
  mobileTokenRequestSchema,
  refreshTokenRequestSchema,
  registerRequestSchema,
  resetPasswordCheckRequestSchema,
} from './auth';

describe('authentication request contracts', () => {
  it('rejects unknown request properties', () => {
    expect(
      loginRequestSchema.safeParse({
        email: 'driver@parkio.dev',
        password: 'password',
        rememberMe: true,
      }).success,
    ).toBe(false);
    expect(
      registerRequestSchema.safeParse({
        email: 'driver@parkio.dev',
        password: 'ValidPassword123',
        phoneNumber: '05321112233',
      }).success,
    ).toBe(false);
    expect(
      mobileTokenRequestSchema.safeParse({ refreshToken: 'token', accessToken: 'unexpected' }).success,
    ).toBe(false);
  });

  it('takes the display name typed at registration, checked like the profile display name', () => {
    const base = { email: 'driver@parkio.dev', password: 'ValidPassword123' };
    expect(registerRequestSchema.safeParse(base).success).toBe(true);
    expect(registerRequestSchema.safeParse({ ...base, displayName: null }).success).toBe(true);
    expect(registerRequestSchema.safeParse({ ...base, displayName: 'Ada' }).success).toBe(true);
    expect(registerRequestSchema.safeParse({ ...base, displayName: ' A ' }).success).toBe(false);
    expect(registerRequestSchema.safeParse({ ...base, displayName: 'a'.repeat(51) }).success).toBe(
      false,
    );
    // C22: a control character is refused even where trimming would leave a valid name.
    expect(registerRequestSchema.safeParse({ ...base, displayName: 'Ada\n' }).success).toBe(false);
    expect(registerRequestSchema.safeParse({ ...base, displayName: '\u00A0A\u00A0' }).success).toBe(true);
  });

  it('sends the appeal session and the reset-link check with their fields only', () => {
    expect(
      appealSessionRequestSchema.safeParse({ email: 'driver@parkio.dev', password: 'wrong-password' })
        .success,
    ).toBe(true);
    expect(
      appealSessionRequestSchema.safeParse({
        email: 'driver@parkio.dev',
        password: 'wrong-password',
        rememberMe: true,
      }).success,
    ).toBe(false);
    expect(resetPasswordCheckRequestSchema.safeParse({ token: 'reset-token-1' }).success).toBe(true);
    expect(resetPasswordCheckRequestSchema.safeParse({ token: '' }).success).toBe(false);
  });

  it('keeps the native credential body explicit and non-empty', () => {
    expect(mobileTokenRequestSchema.safeParse({ refreshToken: 'native-refresh-token' }).success).toBe(
      true,
    );
    expect(mobileTokenRequestSchema.safeParse({ refreshToken: '' }).success).toBe(false);
    expect(refreshTokenRequestSchema.safeParse(undefined).success).toBe(true);
    expect(logoutRequestSchema.safeParse(undefined).success).toBe(true);
  });

  it('lets a sign-out name the account it expects to end, from a browser or a native app', () => {
    const expectedUserId = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';
    for (const body of [
      { expectedUserId },
      { refreshToken: 'native-refresh-token', expectedUserId },
      { refreshToken: 'native-refresh-token' },
    ]) {
      expect(logoutRequestSchema.safeParse(body).success).toBe(true);
    }
    for (const body of [
      { expectedUserId: 'not-a-uuid' },
      { refreshToken: '', expectedUserId },
      { expectedUserId, accessToken: 'unexpected' },
    ]) {
      expect(logoutRequestSchema.safeParse(body).success).toBe(false);
    }
  });
});

describe('authentication and error responses', () => {
  it('accepts web, native, and pending-verification auth fixtures', () => {
    expect(authResponseSchema.parse(webAuthResponseFixture)).toEqual(webAuthResponseFixture);
    expect(authResponseSchema.parse(nativeAuthResponseFixture)).toEqual(nativeAuthResponseFixture);
    expect(authResponseSchema.parse(pendingVerificationAuthResponseFixture)).toEqual(
      pendingVerificationAuthResponseFixture,
    );
  });

  it('keeps the CSRF token of a cookie-transport response', () => {
    // #803: the web auth response carries csrfToken (AuthResponse), or null where there is none.
    const withToken = { ...webAuthResponseFixture, csrfToken: 'csrf-web' };
    const withNullToken = { ...webAuthResponseFixture, csrfToken: null };

    expect(authResponseSchema.parse(withToken)).toEqual(withToken);
    expect(authResponseSchema.parse(withNullToken)).toEqual(withNullToken);
  });

  it('strips additive response fields recursively', () => {
    const parsed = authResponseSchema.parse({
      ...webAuthResponseFixture,
      futureAuthField: 'ignored',
      user: { ...webAuthResponseFixture.user, futureUserField: 'ignored' },
    });

    expect(parsed).not.toHaveProperty('futureAuthField');
    expect(parsed.user).not.toHaveProperty('futureUserField');
  });

  it('fails closed for unknown auth enum values', () => {
    expect(
      authResponseSchema.safeParse({
        ...webAuthResponseFixture,
        user: { ...webAuthResponseFixture.user, status: 'DEACTIVATED' },
      }).success,
    ).toBe(false);
  });

  it('validates the standard ApiError while tolerating additive fields', () => {
    const parsed = apiErrorSchema.parse({
      ...apiErrorFixture,
      futureErrorField: 'ignored',
      fieldErrors: [{ ...apiErrorFixture.fieldErrors[0], futureFieldErrorField: 'ignored' }],
    });

    expect(parsed).not.toHaveProperty('futureErrorField');
    expect(parsed.fieldErrors?.[0]).not.toHaveProperty('futureFieldErrorField');
    expect(apiErrorSchema.safeParse({ ...apiErrorFixture, timestamp: 'not-a-date' }).success).toBe(
      false,
    );
  });
});
