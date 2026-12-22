import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { parkingKeys } from '@/data/keys';
import {
  createCancelParkingSessionMutationOptions,
  createCompleteParkingSessionMutationOptions,
  createConfirmActiveParkingSessionMutationOptions,
  createDeleteParkingSessionHistoryMutationOptions,
  createDeleteParkingSessionMutationOptions,
} from '@/data/mutation-options/parkingSession';
import { useAccountMutation } from './useAccountMutation';

export function useCompleteParkingSessionMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(parkingKeys.sessionsRoot(), createCompleteParkingSessionMutationOptions(sdk, queryClient));
}

export function useConfirmActiveParkingSessionMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(parkingKeys.sessionsRoot(), createConfirmActiveParkingSessionMutationOptions(sdk, queryClient));
}

export function useCancelParkingSessionMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(parkingKeys.sessionsRoot(), createCancelParkingSessionMutationOptions(sdk, queryClient));
}

export function useDeleteParkingSessionMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useMutation(createDeleteParkingSessionMutationOptions(sdk, queryClient));
}

export function useDeleteParkingSessionHistoryMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(parkingKeys.sessionsRoot(), createDeleteParkingSessionHistoryMutationOptions(sdk, queryClient));
}
