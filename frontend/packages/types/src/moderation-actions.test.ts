import { describe, expect, it } from 'vitest';
import { moderationActionsFor } from './index';

describe('moderationActionsFor', () => {
  const admin = ['USER', 'ADMIN'];
  const moderator = ['USER', 'MODERATOR'];

  it('keeps the role rule when no target type is given', () => {
    expect(moderationActionsFor(moderator)).toEqual(['APPROVE', 'REJECT', 'MARK_RISKY']);
    expect(moderationActionsFor(admin)).toEqual([
      'APPROVE',
      'REJECT',
      'MARK_RISKY',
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
    expect(moderationActionsFor(admin, 'PARKING_SPOT')).toEqual(['APPROVE', 'REJECT', 'MARK_RISKY']);
    expect(moderationActionsFor(moderator, 'PARKING_SPOT')).toEqual([
      'APPROVE',
      'REJECT',
      'MARK_RISKY',
    ]);
  });

  it('only dismisses a case about a photo', () => {
    expect(moderationActionsFor(admin, 'MEDIA')).toEqual(['APPROVE']);
    expect(moderationActionsFor(moderator, 'MEDIA')).toEqual(['APPROVE']);
  });

  it('never offers MARK_FILLED', () => {
    for (const targetType of ['PARKING_SPOT', 'MEDIA', 'USER'] as const) {
      expect(moderationActionsFor(['SUPER_ADMIN'], targetType)).not.toContain('MARK_FILLED');
    }
  });
});
