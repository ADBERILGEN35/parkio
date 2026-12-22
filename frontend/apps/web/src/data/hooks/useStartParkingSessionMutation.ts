import { useQueryClient } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { parkingKeys } from '@/data/keys';
import { createStartParkingSessionMutationOptions } from '@/data/mutation-options/startParkingSession';
import { useAccountMutation } from './useAccountMutation';

export function useStartParkingSessionMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(parkingKeys.sessionsRoot(), createStartParkingSessionMutationOptions(sdk, queryClient));
}
