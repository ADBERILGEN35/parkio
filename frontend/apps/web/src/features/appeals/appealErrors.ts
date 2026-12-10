import type { ParkioApiError } from '@parkio/api-client';

/** Friendly wording for expected appeal failures; null falls back to the shared error catalogue. */
export function mapAppealError(error: ParkioApiError, t: (key: string) => string): string | null {
  if (error.status === 404) {
    return t('parking:reports.caseNotFound');
  }
  if (error.code === 'DUPLICATE_APPEAL') return t('parking:reports.duplicateAppeal');
  // The list offered the appeal, so the period has most likely ended since it was read.
  if (error.code === 'CASE_NOT_APPEALABLE') return t('parking:reports.caseNotAppealable');
  if (error.code === 'CASE_NOT_RESOLVED') return t('parking:reports.caseNotResolved');
  return null;
}

/** Errors after which this decision cannot be appealed from this form any more. */
export function isFinalAppealError(error: unknown): boolean {
  const code = (error as Partial<ParkioApiError> | null)?.code;
  return code === 'DUPLICATE_APPEAL' || code === 'CASE_NOT_APPEALABLE';
}
