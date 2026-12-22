import type { UpdatePreferenceRequest } from '@parkio/types';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAccountMutation } from '@/data/hooks/useAccountMutation';
import { meKeys } from '@/data/keys';
import { showError, showSuccess } from '@/lib/toast';

/** A preference; each is saved by a control of its own. */
type PreferenceField = keyof UpdatePreferenceRequest;

/** What a preference's saves are named after in the mutation cache. */
export const preferenceKey = (field: PreferenceField) => [...meKeys.preferences(), field];

/** Saves a preference of the signed-in account, and keeps its answer out of any other's. */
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
  return useAccountMutation(preferenceKey(field), {
    mutationFn: usersApi.updateMyPreferences,
    scope: options.inTurn ? { id: field } : undefined,
    onSuccess: async (next) => {
      // A reload that began before this save would bring the older preferences back.
      await queryClient.cancelQueries({ queryKey: meKeys.preferences(), exact: true });
      queryClient.setQueryData(meKeys.preferences(), next);
      if (options.announce) showSuccess(t('preferences.savedToast'));
    },
    onError: () => {
      showError(t('preferences.saveError'));
      options.onFailed?.();
    },
  });
}
