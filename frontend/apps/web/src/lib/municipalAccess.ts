/** The sign beside the words that say who may park there: a padlock only where that is known. */
export function accessIcon(access: string): string {
  if (access === 'PUBLIC' || access === 'PERMISSIVE') return 'lock_open';
  return access === 'UNKNOWN' ? 'help' : 'lock';
}
