import type { LeaderboardEntry, LevelStanding } from '@parkio/types';

/** Canonical reward amounts from gamification-service V4 seed (not speculative UI copy). */
export const REWARD_HINTS = [
  { points: 5, key: 'leaderboard.how.upload' as const },
  { points: 20, key: 'leaderboard.how.verifiedOwner' as const },
  { points: 5, key: 'leaderboard.how.verifiedVerifier' as const },
  { points: 30, key: 'leaderboard.how.claimedOwner' as const },
  { points: 10, key: 'leaderboard.how.claimedClaimer' as const },
] as const;

export type TopContributorMode = 'empty' | 'one' | 'two' | 'podium';

export function topContributorMode(count: number): TopContributorMode {
  if (count <= 0) return 'empty';
  if (count === 1) return 'one';
  if (count === 2) return 'two';
  return 'podium';
}

/**
 * Whether a row is the caller's own. Older servers send the real user id, which matches the
 * caller's own id; newer ones send a pseudonymous id and mark the caller's row with `isMe`
 * instead. Either answer marks "you".
 */
export function isOwnEntry(entry: LeaderboardEntry, selfId?: string | null): boolean {
  if ('isMe' in entry && entry.isMe === true) return true;
  return Boolean(selfId) && entry.userId === selfId;
}

export function partitionLeaderboard(entries: LeaderboardEntry[], selfId?: string) {
  return {
    podium: entries.slice(0, 3),
    rest: entries.slice(3),
    selfEntry: entries.find((entry) => isOwnEntry(entry, selfId)) ?? null,
  };
}

/**
 * The name of a driver without a display name: the server's `handle`, the same for every viewer.
 * An older server sends none; there the short id of the row stands in, as before.
 */
export function anonymousDriverLabel(
  entry: Pick<LeaderboardEntry, 'userId' | 'handle'>,
  format: (shortId: string) => string,
): string {
  return format(entry.handle || entry.userId.replace(/-/g, '').slice(0, 4).toUpperCase());
}

export function truncateDisplayName(name: string, max = 18): string {
  const trimmed = name.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, Math.max(1, max - 1)).trimEnd()}...`;
}

/** Level progress from GET /gamification/me/level — omit when backend has no next level. */
export function standingProgress(standing: LevelStanding | null | undefined): {
  fraction: number | null;
  pointsToNext: number | null;
  nextMin: number | null;
} {
  if (!standing || standing.nextLevelMinPoints == null || standing.pointsToNextLevel == null) {
    return { fraction: null, pointsToNext: null, nextMin: null };
  }
  const span = standing.nextLevelMinPoints - standing.currentLevelMinPoints;
  const fraction =
    span > 0
      ? Math.min(1, Math.max(0, (standing.totalPoints - standing.currentLevelMinPoints) / span))
      : 1;
  return {
    fraction,
    pointsToNext: Math.max(0, standing.pointsToNextLevel),
    nextMin: standing.nextLevelMinPoints,
  };
}
