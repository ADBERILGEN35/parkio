import type { AxiosInstance } from 'axios';
import type {
  AppealSessionRequest,
  AppealSessionResponse,
  CaseAboutMe,
  CreateAppealRequest,
  ModerationAppeal,
} from '@parkio/types';
import { withSessionlessAuth } from './client';
import type { RequestOptions } from './request-options';

/**
 * The suspended-account appeal flow. A suspended account has no app session: its password opens
 * a short appeal session whose token only reads the decisions about the account and files an
 * appeal. Every call here stands outside the app's session: the appeal token is passed in
 * explicitly and never stored, a 401 never refreshes, and a 401 or 403 never ends or restricts
 * the app's session (the caller decides: 401 TOKEN_REVOKED means "sign in again").
 *
 * Kept apart from `createAuthApi` and `createModerationApi` so the bundler can leave it in the
 * pages that use it.
 */
export function createAppealApi(client: AxiosInstance) {
  return {
    /**
     * `POST /auth/appeal-session`. 200 for a SUSPENDED account, with `accessToken` and no refresh
     * token. Otherwise what sign-in answers (401 INVALID_CREDENTIALS, 403 USER_NOT_ACTIVE or
     * ACCOUNT_NOT_VERIFIED, 429 RATE_LIMITED with Retry-After), and 409 ACCOUNT_NOT_SUSPENDED for
     * an active account. A gateway that does not list the path yet answers 401 MISSING_TOKEN:
     * that means "not available yet", never "wrong password" (401 INVALID_CREDENTIALS).
     */
    startAppealSession(body: AppealSessionRequest): Promise<AppealSessionResponse> {
      return client
        .post<AppealSessionResponse>('/auth/appeal-session', body, withSessionlessAuth({}, null))
        .then((r) => r.data);
    },

    /** `GET /moderation/cases/me` with the appeal token: the decisions about the account. */
    getCasesAboutMe(appealAccessToken: string, options?: RequestOptions): Promise<CaseAboutMe[]> {
      return client
        .get<CaseAboutMe[]>(
          '/moderation/cases/me',
          withSessionlessAuth({ signal: options?.signal }, appealAccessToken),
        )
        .then((r) => r.data);
    },

    /**
     * `POST /moderation/appeals` with the appeal token. 409 CASE_NOT_APPEALABLE after the deadline
     * or for a decision that cannot be appealed, 409 DUPLICATE_APPEAL for a second one.
     */
    createAppeal(appealAccessToken: string, request: CreateAppealRequest): Promise<ModerationAppeal> {
      return client
        .post<ModerationAppeal>('/moderation/appeals', request, withSessionlessAuth({}, appealAccessToken))
        .then((r) => r.data);
    },
  };
}

export type AppealApi = ReturnType<typeof createAppealApi>;
