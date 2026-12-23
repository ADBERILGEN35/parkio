import { isParkioApiError } from '@parkio/api-client';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** The audit action in the app language; a value this build does not know stays as stored. */
export function auditActionLabel(t: Translate, action: string): string {
  const key = `audit.actions.${action}`;
  const translated = t(key);
  return translated === key ? action : translated;
}

/** A role in the app language; a role this build does not know stays as stored. */
export function auditRoleLabel(t: Translate, role: string): string {
  const key = `roles.${role}`;
  const translated = t(key);
  return translated === key ? role : translated;
}

/** The audited resource kind in the app language; an unknown kind stays as stored. */
export function auditTargetLabel(t: Translate, type: string): string {
  const key = `audit.targets.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}

/** The audit result in the app language; a value this build does not know is called unknown, with its value. */
export function auditResultLabel(t: Translate, result: string): string {
  if (result === 'SUCCESS') return t('audit.resultSuccess');
  if (result === 'FAILURE') return t('audit.resultFailure');
  return t('audit.resultUnknown', { value: result });
}

/** The admin users list the user came from (its search, filter and page), if any. */
export function usersListSearch(state: unknown): string {
  const search =
    state !== null && typeof state === 'object' && 'usersSearch' in state
      ? (state as { usersSearch: unknown }).usersSearch
      : undefined;
  return typeof search === 'string' && search.startsWith('?') ? search : '';
}

/**
 * Whether the server refused a read for good: rights that were taken away, an account that is gone. What was
 * loaded before is then not shown any longer; after any other failure it stays on screen.
 */
export function isReadRefused(error: unknown): boolean {
  return isParkioApiError(error) && (error.status === 403 || error.status === 404);
}
