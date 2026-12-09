import { isParkioApiError } from '@parkio/api-client';

/** The registration fields that `POST /auth/register` validates. */
export type RegistrationField = 'email' | 'password';

const FIELD_BY_CODE: Readonly<Record<string, RegistrationField>> = {
  EMAIL_ALREADY_EXISTS: 'email',
  WEAK_PASSWORD: 'password',
  PASSWORD_TOO_LONG: 'password',
};

/**
 * The field a registration error is about: by its code, or else by the first field path of a
 * validation error (`fieldErrors[].field`). `byPath` marks the second case, whose code says nothing
 * about the field and whose own message is English. Null: the error belongs to the whole form.
 */
export function registrationErrorField(
  error: unknown,
): { field: RegistrationField; byPath: boolean } | null {
  if (!isParkioApiError(error)) return null;
  const byCode = FIELD_BY_CODE[error.code];
  if (byCode) return { field: byCode, byPath: false };
  const path = error.fieldErrors?.find((entry) => entry.field === 'email' || entry.field === 'password');
  return path ? { field: path.field as RegistrationField, byPath: true } : null;
}
