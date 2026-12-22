import { useQueryClient } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { meKeys } from '@/data/keys';
import {
  createCancelSmartReturnTodayMutationOptions,
  createSmartReturnLeftByCarMutationOptions,
  createSmartReturnNotByCarMutationOptions,
  createUpdateSmartReturnSettingsMutationOptions,
} from '@/data/mutation-options/smart-return';
import { useAccountMutation } from './useAccountMutation';

export function useSmartReturnLeftByCarMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(meKeys.smartReturn(), createSmartReturnLeftByCarMutationOptions(sdk, queryClient));
}

export function useSmartReturnNotByCarMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(meKeys.smartReturn(), createSmartReturnNotByCarMutationOptions(sdk, queryClient));
}

export function useCancelSmartReturnTodayMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(meKeys.smartReturn(), createCancelSmartReturnTodayMutationOptions(sdk, queryClient));
}

export function useUpdateSmartReturnSettingsMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(meKeys.smartReturn(), createUpdateSmartReturnSettingsMutationOptions(sdk, queryClient));
}