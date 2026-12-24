import { useSteadyFailure } from '@/hooks/useSteadyFailure';
import { apiErrorCode } from '@/lib/apiErrors';
import { discoveryLoadState } from './discoveryQueryState';

/** {@link useSteadyFailure} for a discovery read, with the words for each kind of failure (#683). */
export function useSteadyLoad(
  read: Parameters<typeof discoveryLoadState>[0] & { refetch: () => unknown },
  /** What is asked: another search starts afresh. */
  search: string,
) {
  const { state, error, retry } = useSteadyFailure(
    {
      state: discoveryLoadState(read),
      error: read.isError ? read.error : null,
      refetch: read.refetch,
    },
    search,
  );
  return {
    state,
    error,
    /** The server's code for the failure. */
    code: error ? apiErrorCode(error) : null,
    retry,
  };
}
