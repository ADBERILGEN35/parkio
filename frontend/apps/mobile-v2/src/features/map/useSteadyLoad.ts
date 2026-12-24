import { useState } from 'react';
import { apiErrorCode } from '@/lib/apiErrors';
import { discoveryLoadState } from './discoveryQueryState';

/**
 * Where a read stands that is asked again by itself every half minute. One that has never had an
 * answer drops its failure while the next request runs, so its notice would go, come back and be
 * read out again each time. Here the failure stays until there is an answer; only a retry by hand
 * shows the loading.
 */
export function useSteadyLoad(
  read: Parameters<typeof discoveryLoadState>[0] & { refetch: () => unknown },
  /** What is asked: another search starts afresh. */
  search: string,
) {
  const state = discoveryLoadState(read);
  const code = read.isError ? apiErrorCode(read.error) : null;
  const [last, setLast] = useState({ search, state, code });
  const [asked, setAsked] = useState(false);
  if (
    state !== 'loading' &&
    (last.search !== search || last.state !== state || last.code !== code)
  ) {
    setLast({ search, state, code });
  }
  const stays = state === 'loading' && !asked && last.search === search && last.state !== 'ready';
  return {
    state: stays ? last.state : state,
    /** The server's code for the failure. */
    code: stays ? last.code : code,
    retry: () => {
      setAsked(true);
      void Promise.resolve(read.refetch()).finally(() => setAsked(false));
    },
  };
}
