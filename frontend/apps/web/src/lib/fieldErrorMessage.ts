import type { FieldError } from 'react-hook-form';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * `setError` type for a message the page has already translated; it is shown as it is.
 * Every other error is described from its issue kind, never from the schema's own text.
 */
export const TRANSLATED_ERROR = 'translated';

/** What a field accepts, for the sentence that explains a refused value. */
export interface FieldRules {
  /** The field's visible label, used inside the sentence. */
  label: string;
  /** Text fields count characters; number fields compare the value. Default: text. */
  kind?: 'text' | 'number';
  min?: number;
  max?: number;
  /** Translation keys for issue kinds this field explains in its own words (for example a refine). */
  issues?: Partial<Record<string, string>>;
}

/**
 * Turns a react-hook-form error raised by a zod schema into a translated sentence. The shared
 * validation package writes English messages; those are never shown. The issue kind (zod's issue code,
 * which the resolver passes as `type`) and the field's rules pick the sentence, with a translated
 * "check this field" when no sentence fits.
 */
export function fieldErrorMessage(
  t: Translate,
  error: FieldError | undefined,
  rules: FieldRules,
): string | undefined {
  if (!error) return undefined;
  if (error.type === TRANSLATED_ERROR && error.message) return error.message;

  const values = { label: rules.label, min: rules.min, max: rules.max };
  const own = rules.issues?.[error.type];
  if (own) return t(own, values);

  const isNumber = rules.kind === 'number';
  if (error.type === 'too_big' && rules.max !== undefined) {
    return t(isNumber ? 'validation:field.numberMax' : 'validation:field.textMax', values);
  }
  if (error.type === 'too_small' && rules.min !== undefined) {
    return t(isNumber ? 'validation:field.numberMin' : 'validation:field.textMin', values);
  }
  if (error.type === 'invalid_type' && isNumber) {
    return t('validation:field.wholeNumber', values);
  }
  return t('validation:field.invalid', values);
}
