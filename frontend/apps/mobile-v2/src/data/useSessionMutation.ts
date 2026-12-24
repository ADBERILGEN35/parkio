import {
  // eslint-disable-next-line no-restricted-imports -- the one place that adds the check
  useMutation,
  type DefaultError,
  type MutationFunction,
  type UseMutationOptions,
  type UseMutationResult,
} from '@tanstack/react-query';
import { useAuthStore } from '@/state/authStore';

/** The session that sent the request is over: its answer, or its failure, is not handed on. */
export class SessionEndedError extends Error {
  constructor() {
    super('session_ended');
    this.name = 'SessionEndedError';
  }
}

/**
 * `useMutation` for the requests of the signed-in person. A request can outlast its session: a
 * sign-out cancels the queries, not the mutations, and these callbacks run even when their page is
 * gone. A late answer would reach the cache, the forms and the messages of the person who signed in
 * next. Here it is dropped: none of these callbacks runs, and whoever waits for the mutation gets a
 * {@link SessionEndedError}, which is no failure to tell anybody. (Callbacks given to `mutate` end
 * with their page.)
 */
export function useSessionMutation<
  TData = unknown,
  TError = DefaultError,
  TVariables = void,
  TOnMutateResult = unknown,
>({
  mutationFn,
  onError,
  onSettled,
  ...options
}: UseMutationOptions<TData, TError, TVariables, TOnMutateResult> & {
  mutationFn: MutationFunction<TData, TVariables>;
}): UseMutationResult<TData, TError, TVariables, TOnMutateResult> {
  return useMutation<TData, TError, TVariables, TOnMutateResult>({
    ...options,
    mutationFn: async (variables, context) => {
      const { sessionGeneration } = useAuthStore.getState();
      const sessionEnded = () => useAuthStore.getState().sessionGeneration !== sessionGeneration;
      try {
        const answer = await mutationFn(variables, context);
        if (!sessionEnded()) return answer;
      } catch (error) {
        if (!sessionEnded()) throw error;
      }
      throw new SessionEndedError();
    },
    onError: (error, ...rest) =>
      error instanceof SessionEndedError ? undefined : onError?.(error, ...rest),
    onSettled: (data, error, ...rest) =>
      error instanceof SessionEndedError ? undefined : onSettled?.(data, error, ...rest),
  });
}
