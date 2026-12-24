import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { meKeys } from '@/data/keys';
import {
  createCancelSmartReturnTodayMutationOptions,
  createSmartReturnLeftByCarMutationOptions,
  createSmartReturnNotByCarMutationOptions,
  createUpdateSmartReturnSettingsMutationOptions,
} from '@/data/mutation-options/smart-return';
import { accountMutationKey, useAccountMutation, useSignedInAccount } from './useAccountMutation';

/** Named apart from today's answers, which leave the settings alone. */
const settingsKey = () => [...meKeys.smartReturn(), 'settings'];

/** Runs after the page was left too, unlike the callbacks given to `mutate`. */
type OnFailure = (error: Error) => void;

export function useSmartReturnLeftByCarMutation(onError?: OnFailure) {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(meKeys.smartReturn(), {
    ...createSmartReturnLeftByCarMutationOptions(sdk, queryClient),
    onError,
  });
}

export function useSmartReturnNotByCarMutation(onError?: OnFailure) {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(meKeys.smartReturn(), {
    ...createSmartReturnNotByCarMutationOptions(sdk, queryClient),
    onError,
  });
}

export function useCancelSmartReturnTodayMutation(onError?: OnFailure) {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(meKeys.smartReturn(), {
    ...createCancelSmartReturnTodayMutationOptions(sdk, queryClient),
    onError,
  });
}

export function useUpdateSmartReturnSettingsMutation(onError?: OnFailure) {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(settingsKey(), {
    ...createUpdateSmartReturnSettingsMutationOptions(sdk, queryClient),
    onError,
  });
}

/**
 * Whether a change of the settings is still on its way, whichever control sent it. The server may handle a second
 * one first: the save before it would then store a deleted home again, after the page has said that it is gone.
 */
export function useSmartReturnSettingsWaiting() {
  const { accountId } = useSignedInAccount();
  return useIsMutating({ mutationKey: accountMutationKey(settingsKey(), accountId) }) > 0;
}
