import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { createStartParkingSessionMutationOptions } from '@/data/mutation-options/startParkingSession';

export function useStartParkingSessionMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useMutation(createStartParkingSessionMutationOptions(sdk, queryClient));
}
