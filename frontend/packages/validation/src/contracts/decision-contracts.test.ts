import {
  CLAIM_UNDO_RESULTS,
  isAppealedCaseTargetType,
  isCommunityWarning,
  isModerationAction,
  isModerationCaseReason,
  isReportCaseClosed,
  isWithdrawnByOwner,
} from '@parkio/types';
import { describe, expect, it } from 'vitest';
import { activeParkingSessionFixture, cancelledParkingSessionFixture } from './contract-fixtures';
import { pointTransactionEntryResponseSchema } from './gamification';
import {
  caseAboutMeListResponseSchema,
  caseAboutMeResponseSchema,
  moderationAppealListResponseSchema,
  moderationAppealResponseSchema,
  moderationCaseResponseSchema,
  moderationReportListResponseSchema,
} from './moderation';
import {
  parkingSessionHistoryResponseFallbacks,
  parkingSessionHistoryResponseSchema,
  parkingSessionResponseFallbacks,
  parkingSessionResponseSchema,
  publicSpotListResponseSchema,
  publicSpotResponseSchema,
  spotResponseSchema,
  spotReviewQueueItemResponseSchema,
} from './parking';
import { parseResponseContract } from './unknown-enum';

const id = '8a56ef7e-69de-4f3c-8fe5-32b83d67f1b4';
const otherId = 'd431ad5a-f8ce-4be2-b4dc-248b47990b39';
const instant = '2026-07-22T12:00:00Z';

/*
 * Fields added for appeals, refunds, ended spots and the community warning. Each is optional: an
 * answer from an older server (without them) still parses, and a newer one is read in full.
 */
describe('decision and appeal answers', () => {
  const caseAboutMe = {
    id,
    reason: 'ILLEGAL_OR_RISKY',
    resolutionAction: 'REJECT',
    resolvedAt: instant,
    appealable: true,
    appealStatus: null,
  };

  it('reads a spot decision about the caller with its spot and appeal deadline', () => {
    const spotDecision = { ...caseAboutMe, targetType: 'PARKING_SPOT', spotId: otherId, appealDeadline: instant };
    expect(caseAboutMeResponseSchema.parse(spotDecision)).toEqual(spotDecision);
    const accountDecision = { ...caseAboutMe, targetType: 'USER', spotId: null, appealDeadline: null };
    expect(caseAboutMeResponseSchema.parse(accountDecision)).toEqual(accountDecision);
  });

  it('keeps a decision about a target this build does not know, with its value as it is', () => {
    const list = parseResponseContract(caseAboutMeListResponseSchema, [
      { ...caseAboutMe, targetType: 'PARKING_AREA' },
      { ...caseAboutMe, id: otherId, targetType: 'USER' },
    ]);
    expect(list).toMatchObject({ success: true, fallbacksApplied: 0, droppedItems: 0 });
    expect(list.success && list.data.map((item) => item.targetType)).toEqual(['PARKING_AREA', 'USER']);
    expect(['USER', 'PARKING_SPOT', 'PARKING_AREA', null, undefined].map(isAppealedCaseTargetType)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it('reads a decision from an older server without the new fields', () => {
    expect(caseAboutMeResponseSchema.parse(caseAboutMe)).toEqual(caseAboutMe);
  });

  it('refuses a malformed spot id or deadline', () => {
    expect(caseAboutMeResponseSchema.safeParse({ ...caseAboutMe, spotId: 'spot-1' }).success).toBe(false);
    expect(caseAboutMeResponseSchema.safeParse({ ...caseAboutMe, appealDeadline: 'soon' }).success).toBe(
      false,
    );
  });

  const appeal = {
    id,
    appealUserId: otherId,
    caseId: id,
    note: null,
    status: 'OPEN',
    resolverModeratorId: null,
    resolutionNote: null,
    createdAt: instant,
    resolvedAt: null,
  };

  it('reads the appealed decision with an appeal, and an appeal without it', () => {
    const withCase = {
      ...appeal,
      caseTargetType: 'PARKING_SPOT',
      caseTargetId: otherId,
      caseReason: 'AI_UNCERTAIN',
      caseResolutionAction: 'MARK_RISKY',
      caseResolvedAt: instant,
    };
    expect(moderationAppealResponseSchema.parse(withCase)).toEqual(withCase);
    const unknownCase = {
      ...appeal,
      caseTargetType: null,
      caseTargetId: null,
      caseReason: null,
      caseResolutionAction: null,
      caseResolvedAt: null,
    };
    expect(moderationAppealResponseSchema.parse(unknownCase)).toEqual(unknownCase);
    expect(moderationAppealResponseSchema.parse(appeal)).toEqual(appeal);
  });

  it('keeps an appeal whose decision has a target, reason or action this build does not know', () => {
    const newer = {
      ...appeal,
      caseTargetType: 'PARKING_AREA',
      caseTargetId: otherId,
      caseReason: 'A_REASON_ADDED_LATER',
      caseResolutionAction: 'AN_ACTION_ADDED_LATER',
      caseResolvedAt: instant,
    };
    const list = parseResponseContract(moderationAppealListResponseSchema, [newer, { ...appeal, id: otherId }]);
    expect(list).toMatchObject({ success: true, fallbacksApplied: 0, droppedItems: 0 });
    expect(list.success && list.data[0]).toEqual(newer);
    expect(isAppealedCaseTargetType(newer.caseTargetType)).toBe(false);
    expect(isModerationCaseReason(newer.caseReason)).toBe(false);
    expect(isModerationAction(newer.caseResolutionAction)).toBe(false);
    expect([isModerationCaseReason('AI_UNCERTAIN'), isModerationAction('MARK_RISKY')]).toEqual([true, true]);
  });

  it('reads when and how the spot of an open case ended, with any end reason', () => {
    const staffCase = {
      id,
      targetType: 'PARKING_SPOT',
      targetId: otherId,
      reason: 'WRONG_LOCATION',
      severity: 'MEDIUM',
      status: 'OPEN',
      assignedModeratorId: null,
      reportCount: 1,
      resolutionAction: null,
      resolutionNote: null,
      openedAt: instant,
      updatedAt: instant,
      resolvedAt: null,
    };
    expect(moderationCaseResponseSchema.parse(staffCase)).toEqual(staffCase);
    for (const spotEndReason of ['EXPIRED', 'FILLED', 'CLAIMED', 'A_REASON_ADDED_LATER', null]) {
      const ended = { ...staffCase, spotEndedAt: spotEndReason ? instant : null, spotEndReason };
      expect(moderationCaseResponseSchema.parse(ended)).toEqual(ended);
    }
    for (const approvalTooLate of [true, false]) {
      const decided = { ...staffCase, status: 'RESOLVED', resolutionAction: 'APPROVE', approvalTooLate };
      expect(moderationCaseResponseSchema.parse(decided)).toEqual(decided);
    }
  });

  it('marks a refund in the points history, and reads a row without the mark', () => {
    const row = {
      sourceType: 'PENALTY_ILLEGAL_RISK',
      direction: 'EARNED',
      points: 25,
      relatedSpotId: otherId,
      createdAt: instant,
    };
    expect(pointTransactionEntryResponseSchema.parse({ ...row, refund: true })).toEqual({ ...row, refund: true });
    expect(pointTransactionEntryResponseSchema.parse(row)).toEqual(row);
    expect(pointTransactionEntryResponseSchema.safeParse({ ...row, refund: 'yes' }).success).toBe(false);
  });
});

describe('community warning on a public spot', () => {
  const spot = {
    id,
    mediaId: otherId,
    latitude: 38.45,
    longitude: 27.2,
    addressText: null,
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'SUSPICIOUS',
    expiresAt: instant,
    createdAt: instant,
    updatedAt: instant,
  };

  it('reads both warnings, none, and an answer from an older server', () => {
    for (const communityWarning of ['MAYBE_TAKEN', 'REPORTED_RISKY', null]) {
      expect(publicSpotResponseSchema.parse({ ...spot, communityWarning })).toEqual({ ...spot, communityWarning });
    }
    expect(publicSpotResponseSchema.parse(spot)).toEqual(spot);
  });

  it("keeps the warning in the owner's view, and reads that view from a server without it", () => {
    const own = { ...spot, ownerUserId: otherId, confidenceScore: 1, verificationCount: 0, filledReportCount: 1 };
    expect(spotResponseSchema.parse({ ...own, communityWarning: 'MAYBE_TAKEN' })).toEqual({
      ...own,
      communityWarning: 'MAYBE_TAKEN',
    });
    expect(spotResponseSchema.parse(own)).toEqual(own);
  });

  it('keeps why an own spot ended, also a reason this build does not know (PG-2)', () => {
    for (const endReason of ['WITHDRAWN_BY_OWNER', 'A_REASON_ADDED_LATER', null]) {
      const ended = { ...spot, status: 'EXPIRED', endReason };
      const own = { ...ended, ownerUserId: otherId, confidenceScore: 1, verificationCount: 0, filledReportCount: 1 };
      expect(publicSpotResponseSchema.parse(ended)).toEqual(ended);
      expect(spotResponseSchema.parse(own)).toEqual(own);
      expect(isWithdrawnByOwner(ended)).toBe(endReason === 'WITHDRAWN_BY_OWNER');
    }
    expect(isWithdrawnByOwner(publicSpotResponseSchema.parse(spot))).toBe(false);
  });

  it('keeps a spot whose warning this build does not know; the helper reads it as no warning', () => {
    const detail = parseResponseContract(publicSpotResponseSchema, { ...spot, communityWarning: 'CROWDED' });
    expect(detail).toMatchObject({ success: true, fallbacksApplied: 0, droppedItems: 0 });
    expect(detail.success && detail.data.communityWarning).toBe('CROWDED');

    const list = parseResponseContract(publicSpotListResponseSchema, [
      { ...spot, communityWarning: 'CROWDED' },
      { ...spot, id: otherId, communityWarning: 'MAYBE_TAKEN' },
    ]);
    expect(list).toMatchObject({ success: true, fallbacksApplied: 0, droppedItems: 0 });
    expect(list.success && list.data.map((item) => isCommunityWarning(item.communityWarning))).toEqual([
      false,
      true,
    ]);
  });
});

describe('state of the case a report opened', () => {
  const report = {
    id,
    reporterUserId: otherId,
    targetType: 'PARKING_SPOT',
    targetId: otherId,
    reason: 'WRONG_LOCATION',
    description: null,
    caseId: otherId,
    createdAt: instant,
  };

  it('reads an open, a closed and no case, an unknown state, and an answer from an older server', () => {
    const reports = [
      { ...report, caseState: 'OPEN' },
      { ...report, id: otherId, caseState: 'CLOSED' },
      { ...report, caseId: null, caseState: null },
      { ...report, caseState: 'ARCHIVED' },
      report,
    ];
    const parsed = parseResponseContract(moderationReportListResponseSchema, reports);

    expect(parsed).toMatchObject({ success: true, fallbacksApplied: 0, droppedItems: 0 });
    expect(parsed.success && parsed.data).toEqual(reports);
    expect(parsed.success && parsed.data.map(isReportCaseClosed)).toEqual([false, true, false, false, false]);
    expect(moderationReportListResponseSchema.safeParse([{ ...report, caseState: 1 }]).success).toBe(false);
  });
});

/*
 * Claim undo, the claimer's view of the spot, the viewer's ownership and the review-queue timing.
 * All optional: an answer from an older server, without them, still parses.
 */
describe('claim undo, ownership and review timing fields', () => {
  const listedSpot = {
    id,
    mediaId: otherId,
    latitude: 38.45,
    longitude: 27.2,
    addressText: null,
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    expiresAt: instant,
    createdAt: instant,
    updatedAt: instant,
  };

  it('reads the claimer fields and the owner flag of a public spot, and an answer without them', () => {
    const claimed = {
      ...listedSpot,
      status: 'FILLED',
      expiresAt: null,
      parkingSessionId: otherId,
      claimUndoableUntil: instant,
      viewerOwnsSpot: false,
    };
    expect(publicSpotResponseSchema.parse(claimed)).toEqual(claimed);
    const cannotUndo = { ...claimed, claimUndoableUntil: null };
    expect(publicSpotResponseSchema.parse(cannotUndo)).toEqual(cannotUndo);
    for (const viewerOwnsSpot of [true, false, null]) {
      expect(publicSpotResponseSchema.parse({ ...listedSpot, viewerOwnsSpot })).toEqual({ ...listedSpot, viewerOwnsSpot });
    }
    expect(publicSpotResponseSchema.parse(listedSpot)).toEqual(listedSpot);
    expect(publicSpotResponseSchema.safeParse({ ...claimed, parkingSessionId: 'not-a-uuid' }).success).toBe(false);
    expect(publicSpotResponseSchema.safeParse({ ...claimed, claimUndoableUntil: '2026-07-22' }).success).toBe(false);
    expect(publicSpotResponseSchema.safeParse({ ...listedSpot, viewerOwnsSpot: 'yes' }).success).toBe(false);
  });

  it('reads the claim fields of a parking record, and an answer without them', () => {
    const active = {
      ...activeParkingSessionFixture,
      parkingSource: 'COMMUNITY',
      estimatedFee: null,
      spotId: id,
      claimUndoableUntil: instant,
      claimUndoResult: null,
    };
    expect(parkingSessionResponseSchema.parse(active)).toEqual(active);
    for (const claimUndoResult of CLAIM_UNDO_RESULTS) {
      const cancelled = { ...cancelledParkingSessionFixture, spotId: id, claimUndoableUntil: null, claimUndoResult };
      expect(parkingSessionResponseSchema.parse(cancelled)).toEqual(cancelled);
    }
    expect(parkingSessionResponseSchema.parse(activeParkingSessionFixture)).toEqual(activeParkingSessionFixture);
  });

  it('reads a cancel result this build does not know as no result and keeps the record', () => {
    const cancelled = {
      ...cancelledParkingSessionFixture,
      spotId: id,
      claimUndoableUntil: null,
      claimUndoResult: 'SPOT_HANDED_OVER',
    };
    const single = parseResponseContract(parkingSessionResponseSchema, cancelled, parkingSessionResponseFallbacks);
    expect(single).toMatchObject({ success: true, fallbacksApplied: 1, droppedItems: 0 });
    expect(single.success && single.data).toEqual({ ...cancelled, claimUndoResult: null });

    const history = parseResponseContract(
      parkingSessionHistoryResponseSchema,
      { items: [cancelled, { ...cancelled, id }], nextCursor: null },
      parkingSessionHistoryResponseFallbacks,
    );
    expect(history).toMatchObject({ success: true, fallbacksApplied: 2, droppedItems: 0 });
    expect(history.success && history.data.items.map((item) => item.claimUndoResult)).toEqual([null, null]);
  });

  it('reads the review-queue timing, and an answer without it', () => {
    const item = {
      id,
      mediaId: otherId,
      latitude: 38.45,
      longitude: 27.2,
      addressText: null,
      description: null,
      manualLocationEdited: false,
      suitableVehicleTypes: ['SEDAN'],
      parkingContext: 'STREET_PARKING',
      legalStatus: 'LEGAL',
      violationReasons: [],
      status: 'PENDING_REVIEW',
      createdAt: instant,
      publishableUntil: instant,
      submittedByYou: false,
    };
    const inTime = { ...item, approvalTooLate: false, reviewSecondsLeft: 1_200 };
    const tooLate = { ...item, approvalTooLate: true, reviewSecondsLeft: 0 };
    expect(spotReviewQueueItemResponseSchema.parse(inTime)).toEqual(inTime);
    expect(spotReviewQueueItemResponseSchema.parse(tooLate)).toEqual(tooLate);
    expect(spotReviewQueueItemResponseSchema.parse(item)).toEqual(item);
    for (const reviewSecondsLeft of [-1, 1.5]) {
      expect(spotReviewQueueItemResponseSchema.safeParse({ ...inTime, reviewSecondsLeft }).success).toBe(false);
    }
  });
});
