import { isParkioApiError } from '@parkio/api-client';
import { useQuery } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { meKeys } from '../keys';

/**
 * How far the deletion of the signed-in account has got, or null while the server does not offer
 * deletion (its switch is off). That answer is no failure: it is asked once, and nothing is said or
 * logged about it. Nor is a failed read asked again by itself; the next visit of the page does that.
 */
export function useAccountDeletionStatusQuery() {
  const { accountApi } = useParkioSdk();
  return useQuery({
    queryKey: meKeys.accountDeletion(),
    queryFn: async ({ signal }) => {
      try {
        return await accountApi.deletionStatus(signal);
      } catch (error) {
        if (isParkioApiError(error) && error.code === 'ACCOUNT_ERASURE_DISABLED') return null;
        throw error;
      }
    },
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
