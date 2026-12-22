import type { UpdatePreferenceRequest } from '@parkio/types';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore, useAuthStoreApi } from '@/auth/store';
import { meKeys } from '@/data/keys';
import { showError, showSuccess } from '@/lib/toast';

/** A preference; each is saved by a control of its own. */
type PreferenceField = keyof UpdatePreferenceRequest;

/** Names an account's saves of a preference in the mutation cache, where they outlive its control. */
export const savePreferencesKey = (field: PreferenceField, accountId: string | undefined) => [
  'save-preferences',
  field,
  accountId,
];

/**
 * Saves a preference of the signed-in account. A save can outlive a sign-out, and another account can
 * be signed in by the time it goes out or is answered: it is then not sent, and its answer is neither
 * put among that account's preferences nor announced to it.
 */
export function useSavePreferences(
  field: PreferenceField,
  options: {
    /** Says "saved"; a control that shows it by itself does not need to. */
    announce?: boolean;
    /** Sends one save after the other, so the last choice is the one stored. */
    inTurn?: boolean;
    onFailed?: () => void;
  } = {},
) {
  const { usersApi } = useParkioSdk();
  const { t } = useTranslation('settings');
  const queryClient = useQueryClient();
  const authStore = useAuthStoreApi();
  const accountId = useAuthStore((state) => state.user?.id);
  const isStillSignedIn = () => authStore.getState().user?.id === accountId;
  return useMutation({
    // Names the account, or a card that stays open would hand its running save the next account's id.
    mutationKey: savePreferencesKey(field, accountId),
    mutationFn: async (changes: UpdatePreferenceRequest) => {
      if (!isStillSignedIn()) throw new Error('The account of this choice is no longer signed in.');
      return usersApi.updateMyPreferences(changes);
    },
    scope: options.inTurn ? { id: field } : undefined,
    onSuccess: async (next) => {
      if (!isStillSignedIn()) return;
      // A reload that began before this save would bring the older preferences back.
      await queryClient.cancelQueries({ queryKey: meKeys.preferences(), exact: true });
      queryClient.setQueryData(meKeys.preferences(), next);
      if (options.announce) showSuccess(t('preferences.savedToast'));
    },
    onError: () => {
      if (!isStillSignedIn()) return;
      showError(t('preferences.saveError'));
      options.onFailed?.();
    },
  });
}
