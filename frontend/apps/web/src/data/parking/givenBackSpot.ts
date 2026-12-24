import { isParkioApiError } from '@parkio/api-client';
import { skipToken, useQuery, type QueryClient } from '@tanstack/react-query';
import { parkingKeys } from '@/data/keys';

/**
 * The spots this account gave back by undoing its claim. The server refuses them to this driver from then
 * on, and the spot itself does not say so. Under `spotRoot()`: the list goes with the account's other
 * data at sign-out.
 */
const GIVEN_BACK = [...parkingKeys.spotRoot(), 'given-back'] as const;

export function rememberGivenBack(queryClient: QueryClient, spotId: string): void {
  // No page may be showing the spot, and a query that nobody reads is dropped after some minutes.
  queryClient.setQueryDefaults(GIVEN_BACK, { gcTime: Infinity });
  queryClient.setQueryData<readonly string[]>(GIVEN_BACK, (spotIds = []) =>
    spotIds.includes(spotId) ? spotIds : [...spotIds, spotId],
  );
}

/** Whether this account gave the spot back, as far as this tab knows. */
export function useGivenBack(spotId: string): boolean {
  const { data } = useQuery<readonly string[]>({ queryKey: GIVEN_BACK, queryFn: skipToken });
  return data?.includes(spotId) ?? false;
}

export function isGivenBackRefusal(error: unknown): boolean {
  return isParkioApiError(error) && error.code === 'SPOT_ALREADY_GIVEN_BACK';
}
