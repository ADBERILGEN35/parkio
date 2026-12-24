import type { UpdatePreferenceRequest } from '@parkio/types';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { accountMutationKey, useAccountMutation } from '@/data/hooks/useAccountMutation';
import { meKeys } from '@/data/keys';
import { showError, showSuccess } from '@/lib/toast';
import { useOnPage } from '@/lib/useOnPage';

/** A preference; each is saved by a control of its own. */
type PreferenceField = keyof UpdatePreferenceRequest;

/** What a preference's saves are named after in the mutation cache. */
export const preferenceKey = (field: PreferenceField) => [...meKeys.preferences(), field];

/** Reads, when it is called, the signed-in account's saves of `field` that are under way or waiting. */
export function usePendingSaves(field: PreferenceField) {
  const saves = useQueryClient().getMutationCache();
  const accountId = useAuthStore((state) => state.user?.id);
  return useCallback(
    () => saves.findAll({ mutationKey: accountMutationKey(preferenceKey(field), accountId), status: 'pending' }),
    [saves, field, accountId],
  );
}

/** Saves a preference of the signed-in account, and keeps its answer out of any other's. */
export function useSavePreferences(
  field: PreferenceField,
  options: {
    /** Says "saved"; a control that shows it by itself does not need to. */
    announce?: boolean;
    /** Shows a failure by itself: the toast is only for a user who has left the control. */
    showsFailure?: boolean;
    /** Sends one save after the other, so the last choice is the one stored. */
    inTurn?: boolean;
    /** With `inTurn`: leaves a choice out that a later one replaced while it waited. */
    lastOnly?: boolean;
    onFailed?: () => void;
  } = {},
) {
  const { usersApi } = useParkioSdk();
  const { t } = useTranslation('settings');
  const queryClient = useQueryClient();
  const pendingSaves = usePendingSaves(field);
  const onPage = useOnPage();
  return useAccountMutation(preferenceKey(field), {
    mutationFn: async (request: UpdatePreferenceRequest) =>
      options.lastOnly && pendingSaves().at(-1)?.state.variables !== request
        ? null
        : usersApi.updateMyPreferences(request),
    scope: options.inTurn ? { id: field } : undefined,
    onSuccess: async (next) => {
      if (!next) return;
      // A reload that began before this save would bring the older preferences back.
      await queryClient.cancelQueries({ queryKey: meKeys.preferences(), exact: true });
      queryClient.setQueryData(meKeys.preferences(), next);
      if (options.announce) showSuccess(t('preferences.savedToast'));
    },
    onError: () => {
      if (!options.showsFailure || !onPage.current) showError(t('preferences.saveError'));
      options.onFailed?.();
    },
  });
}
