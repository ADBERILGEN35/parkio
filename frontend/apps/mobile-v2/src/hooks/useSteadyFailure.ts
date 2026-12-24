import { useState } from 'react';

/**
 * Where a read stands that is asked again by itself: by a timer, on coming back to the app, as the
 * connection returns. One that has never had an answer drops its failure while the next request
 * runs, so its notice would go, come back and be read out again each time. Here the failure stays
 * until there is an answer; only a retry by hand shows the loading.
 */
export function useSteadyFailure<State extends string>(
  read: { state: State; error: unknown; refetch: () => unknown },
  /** What is asked: another search starts afresh. */
  search: string | null,
) {
  const { state, error } = read;
  const [last, setLast] = useState({ search, state, error });
  const [asked, setAsked] = useState(false);
  if (
    state !== 'loading' &&
    (last.search !== search || last.state !== state || last.error !== error)
  ) {
    setLast({ search, state, error });
  }
  const stays = state === 'loading' && !asked && last.search === search && last.state !== 'ready';
  return {
    state: stays ? last.state : state,
    error: stays ? last.error : error,
    retry: () => {
      setAsked(true);
      void Promise.resolve(read.refetch()).finally(() => setAsked(false));
    },
  };
}
