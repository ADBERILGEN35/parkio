import type { UpdatePreferenceRequest } from '@parkio/types';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore, useAuthStoreApi } from '@/auth/store';
import { meKeys } from '@/data/keys';
import { showError, showSuccess } from '@/lib/toast';

/** The control a preference is saved from; each saves its own field. */
type PreferenceControl = 'language' | 'notifications' | 'distance';

/** Names an account's saves from one control in the mutation cache, where they outlive the control. */
export const savePreferencesKey = (control: PreferenceControl, accountId: string | undefined) => [
  'save-preferences',
  control,
  accountId,
];

/**
 * Saves preferences of the signed-in account. A save can outlive a sign-out, and another account can
 * be signed in by the time it goes out or is answered: it is then not sent, and its answer is neither
 * put among that account's preferences nor announced to it.
 */
export function useSavePreferences(
  control: PreferenceControl,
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
    mutationKey: savePreferencesKey(control, accountId),
    mutationFn: async (changes: UpdatePreferenceRequest) => {
      if (!isStillSignedIn()) throw new Error('The account of this choice is no longer signed in.');
      return usersApi.updateMyPreferences(changes);
    },
    scope: options.inTurn ? { id: control } : undefined,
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
