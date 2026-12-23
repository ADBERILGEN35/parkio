import copy from './account-deletion-copy.json';
import type { ParkioLocale } from './locale';

/** `NONE`: no deletion was requested. The others are the states of a requested one. */
export const ACCOUNT_DELETION_STATUSES = ['NONE', 'IN_PROGRESS', 'FAILED_RETRYING', 'COMPLETE'] as const;
export type AccountDeletionStatus = (typeof ACCOUNT_DELETION_STATUSES)[number];

/** `GET /account/deletion-status`, and the 202 of `DELETE /account`. */
export interface AccountDeletionState {
  erasureRequestId: string | null;
  status: AccountDeletionStatus;
}

export interface DeleteAccountRequest {
  password: string;
}

/**
 * The sentences of the account deletion screen, one copy for both apps. What is deleted and what
 * stays follows the policy matrix in `docs/architecture/priv-001-account-data-erasure.md`.
 */
export type AccountDeletionTextKey = keyof typeof copy;

/** Every sentence in `locale`, keyed by its name (for the apps' i18n resources). */
export function accountDeletionTexts(locale: ParkioLocale): Record<AccountDeletionTextKey, string> {
  return Object.fromEntries(Object.entries(copy).map(([key, texts]) => [key, texts[locale]])) as Record<
    AccountDeletionTextKey,
    string
  >;
}
