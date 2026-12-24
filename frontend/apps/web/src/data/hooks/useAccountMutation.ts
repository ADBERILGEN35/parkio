import { useMutation, type QueryKey } from '@tanstack/react-query';
import { useAuthStore, useAuthStoreApi } from '@/auth/store';

/** The account signed in at this render, and whether it still is when something arrives later. */
export function useSignedInAccount() {
  const authStore = useAuthStoreApi();
  const accountId = useAuthStore((state) => state.user?.id);
  const now = () => authStore.getState().user?.id;
  return {
    accountId,
    isStillSignedIn: () => now() === accountId,
    /** Unlike the above, not while nobody is: a failure is still told when the server has ended the session. */
    isAnotherSignedIn: () => (now() ?? accountId) !== accountId,
  };
}

/** Names an account's saves of `data` in the mutation cache, where they outlive the control that sent them. */
export const accountMutationKey = (data: QueryKey, accountId: string | undefined) => [...data, accountId];

/**
 * `useMutation` for the signed-in account's own data and actions. A request can outlive a sign-out, and
 * another account can be signed in by the time it goes out or is answered: it is then not sent, and
 * neither `onSuccess` nor `onError` puts its answer among that account's data or announces it there.
 * The same goes while nobody is signed in. `mutateAsync` settles all the same.
 */
export function useAccountMutation<TData, TVariables = void>(
  data: QueryKey,
  options: {
    mutationFn: (variables: TVariables) => Promise<TData>;
    onSuccess?: (answer: TData, variables: TVariables) => unknown;
    onError?: (error: Error, variables: TVariables) => unknown;
    /** Runs whoever is signed in: for the control's own state only. */
    onSettled?: () => void;
    scope?: { id: string };
  },
) {
  const { accountId, isStillSignedIn } = useSignedInAccount();
  const { mutationFn, onSuccess, onError, onSettled, scope } = options;
  return useMutation({
    // Names the account, or a card that stays open would hand its running save the next account's id.
    mutationKey: accountMutationKey(data, accountId),
    scope,
    onSettled,
    mutationFn: async (variables: TVariables) => {
      if (!isStillSignedIn()) throw new Error('The account of this request is no longer signed in.');
      return mutationFn(variables);
    },
    onSuccess: (answer, variables) => (isStillSignedIn() ? onSuccess?.(answer, variables) : undefined),
    // Without one of its own, the query client's default stays in place.
    ...(onError && {
      onError: (error: Error, variables: TVariables) =>
        isStillSignedIn() ? onError(error, variables) : undefined,
    }),
  });
}
