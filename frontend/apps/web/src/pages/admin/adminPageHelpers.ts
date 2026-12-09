type Translate = (key: string) => string;

/** The audit action in the app language; a value this build does not know stays as stored. */
export function auditActionLabel(t: Translate, action: string): string {
  const key = `audit.actions.${action}`;
  const translated = t(key);
  return translated === key ? action : translated;
}

/** The audited resource kind in the app language; an unknown kind stays as stored. */
export function auditTargetLabel(t: Translate, type: string): string {
  const key = `audit.targets.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}

export function auditResultLabel(t: Translate, result: string): string {
  return result === 'SUCCESS' ? t('audit.resultSuccess') : t('audit.resultFailure');
}

/** The admin users list the user came from (its search, filter and page), if any. */
export function usersListSearch(state: unknown): string {
  const search =
    state !== null && typeof state === 'object' && 'usersSearch' in state
      ? (state as { usersSearch: unknown }).usersSearch
      : undefined;
  return typeof search === 'string' && search.startsWith('?') ? search : '';
}
