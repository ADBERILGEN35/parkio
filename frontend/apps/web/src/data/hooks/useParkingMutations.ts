import type { ReportSpotFormValues, VerifySpotFormValues } from '@parkio/validation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { parkingKeys, reportsKeys } from '@/data/keys';
import {
  createClaimSpotMutationOptions,
  createCreateSpotMutationOptions,
  createReportSpotMutationOptions,
  createVerifySpotMutationOptions,
  createWithdrawSpotMutationOptions,
} from '@/data/mutation-options/parking';
import { useAccountMutation, useSignedInAccount } from './useAccountMutation';

/** Runs after the page was left too, unlike the callbacks given to `mutate`. */
type OnFailure = (error: Error) => void;

export function useVerifySpotMutation(spotId: string, onError?: OnFailure) {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  const options = createVerifySpotMutationOptions(sdk, queryClient, spotId);
  return useAccountMutation(parkingKeys.spot(spotId), {
    mutationFn: (values: VerifySpotFormValues) => options.mutationFn({ result: values.result }),
    onSuccess: options.onSuccess,
    onError,
  });
}

export function useClaimSpotMutation(spotId: string, onError?: OnFailure) {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useAccountMutation(parkingKeys.spot(spotId), {
    ...createClaimSpotMutationOptions(sdk, queryClient, spotId),
    onError,
  });
}

export function useWithdrawSpotMutation(spotId: string) {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  const { isStillSignedIn } = useSignedInAccount();
  return useAccountMutation(
    parkingKeys.spot(spotId),
    createWithdrawSpotMutationOptions(sdk, queryClient, spotId, isStillSignedIn),
  );
}

export function useCreateSpotMutation() {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  return useMutation(createCreateSpotMutationOptions(sdk, queryClient));
}

export function useReportSpotMutation(spotId: string, onError?: OnFailure) {
  const sdk = useParkioSdk();
  const queryClient = useQueryClient();
  const options = createReportSpotMutationOptions(sdk, queryClient, spotId);
  return useAccountMutation(reportsKeys.all, {
    mutationFn: (values: ReportSpotFormValues) =>
      options.mutationFn({
        reason: values.reason,
        description: values.description === '' ? null : values.description,
      }),
    onSuccess: options.onSuccess,
    onError,
  });
}