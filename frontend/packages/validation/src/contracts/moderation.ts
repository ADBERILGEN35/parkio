import { z } from 'zod';
import {
  APPEAL_NOTE_MAX_LENGTH,
  APPEAL_STATUSES,
  MODERATION_ACTIONS,
  MODERATION_CASE_REASONS,
  MODERATION_REASONS,
  MODERATION_SEVERITIES,
  MODERATION_STATUSES,
  MODERATION_TARGET_TYPES,
  REPORT_DESCRIPTION_MAX_LENGTH,
  RESOLUTION_NOTE_MAX_LENGTH,
  SPOT_REVIEW_DECISIONS,
  SPOT_REVIEW_NOTE_MAX_LENGTH,
  type CaseAboutMe,
  type CreateAppealRequest,
  type CreateReportRequest,
  type ModerationAppeal,
  type ModerationCase,
  type ModerationReport,
  type OpenSharerCaseRequest,
  type ResolveAppealRequest,
  type ResolveCaseRequest,
  type SharerCaseLink,
  type SpotReviewDecisionRequest,
} from '@parkio/types';
import { instantSchema, nonNegativeIntegerSchema, uuidSchema } from './primitives';

export const createReportRequestSchema = z
  .object({
    targetType: z.enum(MODERATION_TARGET_TYPES),
    targetId: uuidSchema,
    reason: z.enum(MODERATION_REASONS),
    description: z.string().max(REPORT_DESCRIPTION_MAX_LENGTH).nullable().optional(),
  })
  .strict() satisfies z.ZodType<CreateReportRequest>;

export const createAppealRequestSchema = z
  .object({
    caseId: uuidSchema,
    note: z.string().max(APPEAL_NOTE_MAX_LENGTH).nullable().optional(),
  })
  .strict() satisfies z.ZodType<CreateAppealRequest>;

export const resolveCaseRequestSchema = z
  .object({
    action: z.enum(MODERATION_ACTIONS),
    note: z.string().max(RESOLUTION_NOTE_MAX_LENGTH).nullable().optional(),
  })
  .strict() satisfies z.ZodType<ResolveCaseRequest>;

export const resolveAppealRequestSchema = z
  .object({
    accepted: z.boolean(),
    note: z.string().max(RESOLUTION_NOTE_MAX_LENGTH).nullable().optional(),
  })
  .strict() satisfies z.ZodType<ResolveAppealRequest>;

/** `POST /moderation/spot-reviews/{spotId}/decision` (#808): publish or reject the spot. */
export const spotReviewDecisionRequestSchema = z
  .object({
    decision: z.enum(SPOT_REVIEW_DECISIONS),
    note: z.string().max(SPOT_REVIEW_NOTE_MAX_LENGTH).nullable().optional(),
  })
  .strict() satisfies z.ZodType<SpotReviewDecisionRequest>;

/** `POST /moderation/cases/{id}/sharer-cases` and `/moderation/spot-reviews/{spotId}/sharer-cases` (PG-18). */
export const openSharerCaseRequestSchema = z
  .object({ reason: z.enum(MODERATION_REASONS) })
  .strict() satisfies z.ZodType<OpenSharerCaseRequest>;

export const moderationReportResponseSchema = z
  .object({
    id: uuidSchema,
    reporterUserId: uuidSchema,
    targetType: z.enum(MODERATION_TARGET_TYPES),
    targetId: uuidSchema,
    reason: z.enum(MODERATION_REASONS),
    description: z.string().nullable(),
    caseId: uuidSchema.nullable(),
    createdAt: instantSchema,
    // An open string: an unknown state keeps the report and reads as not closed.
    caseState: z.string().nullable().optional(),
  })
  .strip() satisfies z.ZodType<ModerationReport>;

export const moderationAppealResponseSchema = z
  .object({
    id: uuidSchema,
    appealUserId: uuidSchema,
    caseId: uuidSchema,
    note: z.string().nullable(),
    status: z.enum(APPEAL_STATUSES),
    resolverModeratorId: uuidSchema.nullable(),
    resolutionNote: z.string().nullable(),
    createdAt: instantSchema,
    resolvedAt: instantSchema.nullable(),
    // Open strings: a newer server can add values, and an unknown one must not drop the appeal.
    caseTargetType: z.string().nullable().optional(),
    caseTargetId: uuidSchema.nullable().optional(),
    caseReason: z.string().nullable().optional(),
    caseResolutionAction: z.string().nullable().optional(),
    caseResolvedAt: instantSchema.nullable().optional(),
  })
  .strip() satisfies z.ZodType<ModerationAppeal>;

export const moderationCaseResponseSchema = z
  .object({
    id: uuidSchema,
    targetType: z.enum(MODERATION_TARGET_TYPES),
    targetId: uuidSchema,
    reason: z.enum(MODERATION_CASE_REASONS),
    severity: z.enum(MODERATION_SEVERITIES),
    status: z.enum(MODERATION_STATUSES),
    assignedModeratorId: uuidSchema.nullable(),
    reportCount: nonNegativeIntegerSchema,
    resolutionAction: z.enum(MODERATION_ACTIONS).nullable(),
    resolutionNote: z.string().nullable(),
    openedAt: instantSchema,
    updatedAt: instantSchema,
    resolvedAt: instantSchema.nullable(),
    expiryReason: z.string().nullable().optional(),
    spotEndedAt: instantSchema.nullable().optional(),
    // An open string: parking-service can add end reasons.
    spotEndReason: z.string().nullable().optional(),
    approvalTooLate: z.boolean().optional(),
  })
  .strip() satisfies z.ZodType<ModerationCase>;

export const caseAboutMeResponseSchema = z
  .object({
    id: uuidSchema,
    reason: z.enum(MODERATION_CASE_REASONS),
    resolutionAction: z.enum(MODERATION_ACTIONS),
    resolvedAt: instantSchema,
    appealable: z.boolean(),
    appealStatus: z.enum(APPEAL_STATUSES).nullable(),
    // An open string: a newer server can add targets, and an unknown one must not drop the case.
    targetType: z.string().nullable().optional(),
    spotId: uuidSchema.nullable().optional(),
    appealDeadline: instantSchema.nullable().optional(),
  })
  .strip() satisfies z.ZodType<CaseAboutMe>;

export const sharerCaseLinkResponseSchema = z
  .object({
    caseId: uuidSchema,
    originCaseId: uuidSchema.nullable(),
    parkingSpotId: uuidSchema,
    reason: z.enum(MODERATION_REASONS),
    openedBy: uuidSchema,
    openedAt: instantSchema,
  })
  .strip() satisfies z.ZodType<SharerCaseLink>;

export const moderationReportListResponseSchema = z.array(moderationReportResponseSchema);
export const moderationAppealListResponseSchema = z.array(moderationAppealResponseSchema);
export const caseAboutMeListResponseSchema = z.array(caseAboutMeResponseSchema);
export const sharerCaseLinkListResponseSchema = z.array(sharerCaseLinkResponseSchema);
