import type { AxiosInstance } from 'axios';
import type { ResetPasswordCheckRequest } from '@parkio/types';

/**
 * The reset-link check, kept apart from `createAuthApi` so the bundler can leave it in the reset
 * page that uses it.
 */
export function createPasswordResetApi(client: AxiosInstance) {
  return {
    /**
     * `POST /auth/reset-password/check` (the token goes in the body, never in the address):
     * resolves while the link can still be used, 400 INVALID_RESET_TOKEN otherwise. An older
     * server answers 404 or 405: treat that as "unknown" and let the reset itself decide.
     */
    checkResetToken(body: ResetPasswordCheckRequest): Promise<void> {
      return client.post<void>('/auth/reset-password/check', body).then(() => undefined);
    },
  };
}

export type PasswordResetApi = ReturnType<typeof createPasswordResetApi>;
