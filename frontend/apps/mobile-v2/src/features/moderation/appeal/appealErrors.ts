import { isParkioApiError } from '@parkio/api-client';
import type { Translator } from '@/i18n/LocaleProvider';
import { describeApiError, type FriendlyApiError } from '@/lib/apiErrors';

/**
 * The text for a refused appeal: the shared catalogue's, except CASE_NOT_APPEALABLE. The list
 * offered the appeal, so its period has most likely ended since the list was read: this text says
 * so, where the catalogue's says only that the decision cannot be appealed.
 */
export function describeAppealError(error: unknown, t: Translator): FriendlyApiError {
  if (isParkioApiError(error) && error.code === 'CASE_NOT_APPEALABLE') {
    return { message: t('reports.appeal.notAppealable'), traceId: error.traceId || null, code: error.code };
  }
  return describeApiError(error, t);
}

/** After these, the decision cannot be appealed from this list any more: it is read again. */
export function isFinalAppealError(error: unknown): boolean {
  return (
    isParkioApiError(error) && (error.code === 'DUPLICATE_APPEAL' || error.code === 'CASE_NOT_APPEALABLE')
  );
}
