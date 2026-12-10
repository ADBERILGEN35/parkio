import { describe, expect, it } from 'vitest';
import { MODERATION_ACTIONS, UNSUPPORTED_MODERATION_ACTIONS, moderationActionsFor } from './index';

describe('moderationActionsFor', () => {
  const admin = ['USER', 'ADMIN'];
  const moderator = ['USER', 'MODERATOR'];

  it('keeps the role rule when no target type is given', () => {
    expect(moderationActionsFor(moderator)).toEqual(['APPROVE', 'REJECT']);
    expect(moderationActionsFor(admin)).toEqual([
      'APPROVE',
      'REJECT',
      'REDUCE_TRUST',
      'DEDUCT_POINTS',
      'SUSPEND_USER',
      'RESTORE_USER',
    ]);
  });

  it('offers account actions only for a case about an account', () => {
    expect(moderationActionsFor(admin, 'USER')).toEqual([
      'APPROVE',
      'REDUCE_TRUST',
      'DEDUCT_POINTS',
      'SUSPEND_USER',
      'RESTORE_USER',
    ]);
    expect(moderationActionsFor(moderator, 'USER')).toEqual(['APPROVE']);
  });

  it('offers spot decisions only for a case about a spot', () => {
    expect(moderationActionsFor(admin, 'PARKING_SPOT')).toEqual(['APPROVE', 'REJECT']);
    expect(moderationActionsFor(moderator, 'PARKING_SPOT')).toEqual(['APPROVE', 'REJECT']);
  });

  it('only dismisses a case about a photo', () => {
    expect(moderationActionsFor(admin, 'MEDIA')).toEqual(['APPROVE']);
    expect(moderationActionsFor(moderator, 'MEDIA')).toEqual(['APPROVE']);
  });

  it('never offers a retired action, MARK_FILLED or MARK_RISKY', () => {
    for (const targetType of [undefined, 'PARKING_SPOT', 'MEDIA', 'USER'] as const) {
      expect(moderationActionsFor(['SUPER_ADMIN'], targetType)).not.toContain('MARK_FILLED');
      expect(moderationActionsFor(['SUPER_ADMIN'], targetType)).not.toContain('MARK_RISKY');
    }
  });

  it('keeps the retired actions in the action list, so stored decisions still load', () => {
    expect(MODERATION_ACTIONS).toContain('MARK_FILLED');
    expect(MODERATION_ACTIONS).toContain('MARK_RISKY');
    expect(UNSUPPORTED_MODERATION_ACTIONS).toEqual(['MARK_FILLED', 'MARK_RISKY']);
  });
});
