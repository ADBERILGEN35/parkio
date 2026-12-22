import type { AxiosInstance } from 'axios';
import type { AccountDeletionState, DeleteAccountRequest } from '@parkio/types';

/** Account deletion, apart from `createAuthApi` so that the bundler can leave it in its own page. */
export function createAccountApi(client: AxiosInstance) {
  return {
    /** 403 `ACCOUNT_ERASURE_DISABLED` while the server does not offer deletion. */
    deletionStatus(signal?: AbortSignal): Promise<AccountDeletionState> {
      return client.get<AccountDeletionState>('/account/deletion-status', { signal }).then((r) => r.data);
    },

    /**
     * Starts the deletion (202) and ends every session of the account, this one included. A repeat
     * answers with the running state. A wrong password is 400 `CURRENT_PASSWORD_INCORRECT` (an older
     * auth-service: 401 `INVALID_CREDENTIALS`), too many tries 429 `RATE_LIMITED` with `Retry-After`.
     * The bearer token is enough, so no cookie goes along, and from another origin the browser ignores
     * a cookie in the answer. On the app's own origin it does not: there only the server can leave
     * alone the refresh cookie of an account that has signed in since.
     */
    requestDeletion(body: DeleteAccountRequest): Promise<AccountDeletionState> {
      return client.delete<AccountDeletionState>('/account', { data: body }).then((r) => r.data);
    },
  };
}

export type AccountApi = ReturnType<typeof createAccountApi>;
