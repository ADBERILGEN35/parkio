import type { AxiosInstance } from 'axios';
import type {
  CaseAboutMe,
  CreateAppealRequest,
  CreateReportRequest,
  ModerationAppeal,
  ModerationCase,
  ModerationReport,
  ModerationStatus,
  ResolveAppealRequest,
  ResolveCaseRequest,
  SpotReviewDecisionRequest,
} from '@parkio/types';
import { withUuidPathId } from './pathId';
import type { RequestOptions } from './request-options';

/**
 * Moderation endpoints. The moderator functions need a MODERATOR or ADMIN role, which
 * the gateway and the service enforce; the service also reserves the account-level
 * ones to ADMIN (403 FORBIDDEN). `moderationActionsFor` in `@parkio/types` lists the
 * case actions a role may apply.
 */
export function createModerationApi(client: AxiosInstance) {
  return {
    /** 409 DUPLICATE_REPORT when the same target was already reported for the same reason. */
    createReport(request: CreateReportRequest): Promise<ModerationReport> {
      return client.post<ModerationReport>('/moderation/reports', request).then((r) => r.data);
    },

    getMyReports(options?: RequestOptions): Promise<ModerationReport[]> {
      return client
        .get<ModerationReport[]>('/moderation/reports/me', { signal: options?.signal })
        .then((r) => r.data);
    },

    /**
     * The decisions about the caller: the RESOLVED cases that targeted their account,
     * newest first. `appealable` says whether `createAppeal` still accepts one.
     */
    getCasesAboutMe(options?: RequestOptions): Promise<CaseAboutMe[]> {
      return client
        .get<CaseAboutMe[]>('/moderation/cases/me', { signal: options?.signal })
        .then((r) => r.data);
    },

    /**
     * Only a RESOLVED case that targets the appealing user can be appealed —
     * 404 CASE_NOT_FOUND otherwise, 409 CASE_NOT_RESOLVED / DUPLICATE_APPEAL.
     */
    createAppeal(request: CreateAppealRequest): Promise<ModerationAppeal> {
      return client.post<ModerationAppeal>('/moderation/appeals', request).then((r) => r.data);
    },

    // --- Moderator/admin: MODERATOR or ADMIN, unless a function says ADMIN only ---

    /** Recent cases; `status` is the only filter the backend supports. */
    getModerationCases(status?: ModerationStatus): Promise<ModerationCase[]> {
      return client
        .get<ModerationCase[]>('/moderation/cases', {
          params: status === undefined ? undefined : { status },
        })
        .then((r) => r.data);
    },

    getModerationCase(caseId: string): Promise<ModerationCase> {
      return client.get<ModerationCase>(`/moderation/cases/${caseId}`).then((r) => r.data);
    },

    /**
     * Assigns the case to the calling moderator; 409 INVALID_CASE_STATE if terminal, 409
     * CASE_ASSIGNED when another moderator holds it, unless `takeOver` is true (ask first).
     */
    assignModerationCase(caseId: string, options?: { takeOver?: boolean }): Promise<ModerationCase> {
      return client
        .post<ModerationCase>(
          `/moderation/cases/${caseId}/assign`,
          undefined,
          options?.takeOver === true ? { params: { takeOver: true } } : undefined,
        )
        .then((r) => r.data);
    },

    /**
     * 409 INVALID_CASE_STATE when the case is already resolved/rejected, and for MARK_FILLED,
     * which is refused for every role. REDUCE_TRUST, DEDUCT_POINTS, SUSPEND_USER and
     * RESTORE_USER need ADMIN: 403 FORBIDDEN for a moderator.
     */
    resolveModerationCase(caseId: string, request: ResolveCaseRequest): Promise<ModerationCase> {
      return client
        .post<ModerationCase>(`/moderation/cases/${caseId}/resolve`, request)
        .then((r) => r.data);
    },

    /**
     * Decides a spot from the review queue (`parkingApi.getSpotReviewQueue`, #808): APPROVE
     * publishes it, REJECT rejects it. The decision is recorded on a case, which this returns.
     * 409 INVALID_CASE_STATE when the spot already has a decision; 409 CONFLICT when another
     * moderator decided it at the same moment.
     */
    decideSpotReview(spotId: string, request: SpotReviewDecisionRequest): Promise<ModerationCase> {
      return withUuidPathId(spotId, 'spotId', (id) =>
        client
          .post<ModerationCase>(`/moderation/spot-reviews/${id}/decision`, request)
          .then((r) => r.data),
      );
    },

    /**
     * The reports behind a case, newest first (`size` 1-200). 404 CASE_NOT_FOUND for an unknown
     * case; 403 OWN_CASE_DECISION / OWN_SPOT_DECISION for a case about the caller's own account
     * or spot. A server without this endpoint answers 404 with no code. `description` is null
     * for a reporter whose account was erased.
     */
    getCaseReports(
      caseId: string,
      paging?: { page?: number; size?: number },
      options?: RequestOptions,
    ): Promise<ModerationReport[]> {
      return withUuidPathId(caseId, 'caseId', (id) =>
        client
          .get<ModerationReport[]>(`/moderation/cases/${id}/reports`, {
            params: paging,
            signal: options?.signal,
          })
          .then((r) => r.data),
      );
    },

    /** Reports that opened no case, newest first (`size` 1-200); same refusals as above. */
    getReportsWithoutCase(
      paging?: { page?: number; size?: number },
      options?: RequestOptions,
    ): Promise<ModerationReport[]> {
      return client
        .get<ModerationReport[]>('/moderation/reports', {
          params: { withoutCase: true, ...paging },
          signal: options?.signal,
        })
        .then((r) => r.data);
    },

    /** Recent appeals in every status — the backend takes no filter params. */
    getModerationAppeals(): Promise<ModerationAppeal[]> {
      return client.get<ModerationAppeal[]>('/moderation/appeals').then((r) => r.data);
    },

    /**
     * ADMIN only (403 FORBIDDEN for a moderator): accepting an appeal reverses a sanction.
     * 409 INVALID_APPEAL_STATE when the appeal is not OPEN anymore.
     */
    resolveModerationAppeal(
      appealId: string,
      request: ResolveAppealRequest,
    ): Promise<ModerationAppeal> {
      return client
        .post<ModerationAppeal>(`/moderation/appeals/${appealId}/resolve`, request)
        .then((r) => r.data);
    },
  };
}

export type ModerationApi = ReturnType<typeof createModerationApi>;
