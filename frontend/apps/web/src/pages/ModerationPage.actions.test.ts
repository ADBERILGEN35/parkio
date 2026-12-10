import { MODERATION_ACTIONS, MODERATION_TARGET_TYPES } from '@parkio/types';
import { describe, expect, it } from 'vitest';
import { caseActionsFor, moderationActionAppliesTo } from './ModerationPage.actions';

describe('moderationActionAppliesTo', () => {
  it('matches the target types moderation-service accepts each action for', () => {
    const matrix = Object.fromEntries(
      MODERATION_ACTIONS.map((action) => [
        action,
        MODERATION_TARGET_TYPES.filter((target) => moderationActionAppliesTo(action, target)),
      ]),
    );
    expect(matrix).toEqual({
      APPROVE: ['PARKING_SPOT', 'USER', 'MEDIA'],
      REJECT: ['PARKING_SPOT'],
      MARK_FILLED: [],
      MARK_RISKY: ['PARKING_SPOT'],
      REDUCE_TRUST: ['USER'],
      DEDUCT_POINTS: ['USER'],
      SUSPEND_USER: ['USER'],
      RESTORE_USER: ['USER'],
    });
  });
});

describe('caseActionsFor', () => {
  it('offers an admin only spot decisions on a spot case, without the retired MARK_RISKY', () => {
    expect(caseActionsFor(['ADMIN'], 'PARKING_SPOT')).toEqual(['APPROVE', 'REJECT']);
  });

  it('offers an admin the account actions on an account case', () => {
    expect(caseActionsFor(['ADMIN'], 'USER')).toEqual([
      'APPROVE',
      'REDUCE_TRUST',
      'DEDUCT_POINTS',
      'SUSPEND_USER',
      'RESTORE_USER',
    ]);
  });

  it('offers a moderator only dismissal on an account case', () => {
    expect(caseActionsFor(['MODERATOR'], 'USER')).toEqual(['APPROVE']);
  });

  it('offers only dismissal on a photo case', () => {
    expect(caseActionsFor(['SUPER_ADMIN'], 'MEDIA')).toEqual(['APPROVE']);
  });
});
