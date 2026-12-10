import type { AxiosInstance } from 'axios';
import type { ResetPasswordCheckRequest } from '@parkio/types';
import { withSessionlessAuth } from './client';

/**
 * The reset-link check, kept apart from `createAuthApi` so the bundler can leave it in the reset
 * page that uses it. It is sent without the app's session: no Authorization header, and a 401
 * neither refreshes nor signs anybody out, so the caller always receives the server's own answer.
 */
export function createPasswordResetApi(client: AxiosInstance) {
  return {
    /**
     * `POST /auth/reset-password/check` (the token goes in the body, never in the address):
     * resolves while the link can still be used, 400 INVALID_RESET_TOKEN otherwise. A gateway
     * that does not list the path yet answers 401 MISSING_TOKEN: treat any answer other than
     * those two as "unknown" and let the reset itself decide.
     */
    checkResetToken(body: ResetPasswordCheckRequest): Promise<void> {
      return client
        .post<void>('/auth/reset-password/check', body, withSessionlessAuth({}, null))
        .then(() => undefined);
    },
  };
}

export type PasswordResetApi = ReturnType<typeof createPasswordResetApi>;
