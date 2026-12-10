import { describe, expect, it } from 'vitest';
import { pointTransactionEntryResponseSchema } from './gamification';
import {
  caseAboutMeResponseSchema,
  moderationAppealResponseSchema,
  moderationCaseResponseSchema,
} from './moderation';
import {
  publicSpotListResponseFallbacks,
  publicSpotListResponseSchema,
  publicSpotResponseFallbacks,
  publicSpotResponseSchema,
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

  it('reads a warning this build does not know as no warning, keeping the spot', () => {
    const detail = parseResponseContract(
      publicSpotResponseSchema,
      { ...spot, communityWarning: 'CROWDED' },
      publicSpotResponseFallbacks,
    );
    expect(detail).toMatchObject({ success: true, fallbacksApplied: 1, droppedItems: 0 });
    expect(detail.success && detail.data.communityWarning).toBeNull();

    const list = parseResponseContract(
      publicSpotListResponseSchema,
      [{ ...spot, communityWarning: 'CROWDED' }, { ...spot, id: otherId, communityWarning: 'MAYBE_TAKEN' }],
      publicSpotListResponseFallbacks,
    );
    expect(list).toMatchObject({ success: true, fallbacksApplied: 1, droppedItems: 0 });
    expect(list.success && list.data.map((item) => item.communityWarning)).toEqual([null, 'MAYBE_TAKEN']);
  });
});
