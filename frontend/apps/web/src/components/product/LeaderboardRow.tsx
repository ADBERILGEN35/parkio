import type { LeaderboardEntry } from '@parkio/types';
import { SoftBadge, cn } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '@/lib/format';

/**
 * What the leaderboard shows instead of a name; it is anonymous on web and mobile (owner decision,
 * 2026-11-30). The server's `handle` is the same for every viewer. The user id is not: it is the real
 * one on the caller's own row and a pseudonym on the others. A server that sends no handle gets the
 * first four hex digits of the id.
 */
function anonymousId({ handle, userId }: LeaderboardEntry): string {
  return handle || userId.replace(/-/g, '').slice(0, 4).toUpperCase();
}

/** "Sürücü 9BC1F2" / "Driver 9BC1F2": the only label the leaderboard shows for anyone. */
export function useAnonymousLabel(entry: LeaderboardEntry): string {
  const { t } = useTranslation('parking');
  return t('leaderboard.anonymous', { id: anonymousId(entry) });
}

export function initialsFor(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return '?';
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  return trimmed.slice(0, 2).toUpperCase();
}

export interface LeaderboardRowProps {
  entry: LeaderboardEntry;
  isMe: boolean;
}

export function LeaderboardRow({ entry, isMe }: LeaderboardRowProps) {
  const { t } = useTranslation('parking');
  const label = useAnonymousLabel(entry);

  return (
    <li
      className={cn(
        'flex items-center gap-sm tight:flex-wrap border-b border-outline-variant/20 px-md py-sm last:border-b-0 transition-colors duration-std',
        isMe ? 'border-l-4 border-l-primary bg-primary/5' : 'hover:bg-surface-container-low',
      )}
    >
      <span className="w-6 shrink-0 text-center text-body-md font-semibold text-on-surface-variant">
        {entry.rank}
      </span>

      <span
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-container text-label-md font-bold text-on-primary-container"
        aria-hidden
      >
        {initialsFor(label)}
      </span>

      {/* The name wraps rather than truncates: on a phone the cut part is the suffix that tells rows apart (E2E-WE-36). */}
      <span className="min-w-0 flex-1 break-words text-body-md text-on-surface">
        {label}
        {isMe ? <span className="ml-sm text-label-sm text-primary">{t('leaderboard.you')}</span> : null}
      </span>

      <span className="flex shrink-0 flex-col items-end gap-xs tight:w-full tight:shrink tight:items-start sm:flex-row sm:items-center sm:gap-md">
        <SoftBadge tone="neutral">{t('leaderboard.levelLabel', { level: entry.currentLevel })}</SoftBadge>
        <span className="text-body-md font-semibold text-on-surface">
          {t('leaderboard.pointsValue', { points: formatNumber(entry.totalPoints) })}
        </span>
      </span>
    </li>
  );
}
