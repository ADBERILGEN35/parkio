import { describe, expect, it } from 'vitest';
import { leaderboardResponseSchema } from './gamification';

const ROW = {
  rank: 1,
  userId: '00000000-0000-4000-8000-000000000001',
  totalPoints: 120,
  currentLevel: 2,
};

describe('leaderboard response', () => {
  it('keeps the public handle and the caller marker', () => {
    const parsed = leaderboardResponseSchema.parse([
      { ...ROW, handle: 'Sürücü 4F2A', isMe: true },
      { ...ROW, rank: 2, userId: '00000000-0000-4000-8000-000000000002', handle: null, isMe: false },
    ]);

    expect(parsed[0]).toEqual({ ...ROW, handle: 'Sürücü 4F2A', isMe: true });
    expect(parsed[1]).toMatchObject({ handle: null, isMe: false });
  });

  it('accepts an answer from a server that sends neither field', () => {
    expect(leaderboardResponseSchema.parse([ROW])).toEqual([ROW]);
  });

  it('refuses fields of the wrong type', () => {
    expect(leaderboardResponseSchema.safeParse([{ ...ROW, isMe: 'yes' }]).success).toBe(false);
    expect(leaderboardResponseSchema.safeParse([{ ...ROW, handle: 7 }]).success).toBe(false);
  });
});
