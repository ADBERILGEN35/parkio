import { type LeaderboardEntry } from '@parkio/types';
import {
  Button,
  EmptyState,
  Icon,
  LeaderboardSkeleton,
  MetricCard,
  SoftBadge,
  Surface,
  cn,
} from '@parkio/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { LeaderboardRow, initialsFor, useAnonymousLabel } from '@/components/product/LeaderboardRow';
import { moveLostFocus } from '@/components/routeFocus';
import { gamificationKeys } from '@/data/keys';
import { formatNumber } from '@/lib/format';

/** "Show more" steps over the existing `limit` param (no real pagination). */
const LIMIT_STEPS = [10, 20, 50, 100] as const;

/** Medal classes for the top-3 ranks (one-off podium colours, design system §1.1). */
const MEDAL_CLASSES: Record<number, string> = {
  1: 'bg-[#FFD700] text-on-surface',
  2: 'bg-[#C0C0C0] text-on-surface',
  3: 'bg-[#CD7F32] text-on-primary',
};

/** Avatar ring per podium rank (1st gets the strongest treatment). */
const PODIUM_RING: Record<number, string> = {
  1: 'ring-4 ring-[#FFD700]',
  2: 'ring-2 ring-[#C0C0C0]',
  3: 'ring-2 ring-[#CD7F32]',
};

/**
 * Whether a row is the caller's own. Older servers send the real user id, which matches the
 * caller's own id from their progress; newer ones send a pseudonymous id and mark the caller's row
 * with `isMe` instead. Either answer marks "you".
 */
function isOwnEntry(entry: LeaderboardEntry, myUserId: string | null): boolean {
  if ('isMe' in entry && entry.isMe === true) return true;
  return myUserId !== null && entry.userId === myUserId;
}

/**
 * Leaderboard ("Top Contributors") — P1 Stitch fidelity pass.
 *
 * Built on existing APIs only: `GET /gamification/leaderboard?limit=` (rank,
 * userId, totalPoints, currentLevel) and the caller's own id from
 * `GET /gamification/me/progress`. The board is anonymous, as on mobile (owner
 * decision, 2026-11-30): every row is labelled "Sürücü ABCD" from its user id, and
 * no one's profile is requested. No weekly/monthly periods, spot counts, rank
 * movement, streaks, pagination or avatars are shown — the backend exposes none of
 * these and nothing is invented.
 */
export function LeaderboardPage() {
  const { gamificationApi } = useParkioSdk();
  const { t } = useTranslation('parking');
  const [limitStep, setLimitStep] = useState(0);
  const limit = LIMIT_STEPS[limitStep]!;

  const query = useQuery({
    queryKey: gamificationKeys.leaderboard(limit),
    queryFn: () => gamificationApi.getLeaderboard(limit),
    // "Show more" keeps the loaded rows and the scroll position while the longer list loads.
    placeholderData: keepPreviousData,
  });

  // Best-effort: match the caller's platform user id (from their own progress)
  // against the visible rows so we can highlight + surface their standing. The
  // leaderboard response itself has no "is me" flag.
  const myProgress = useQuery({
    queryKey: gamificationKeys.progress(),
    queryFn: gamificationApi.getMyProgress,
  });
  const myUserId = myProgress.data?.userId ?? null;

  // A failed "show more" keeps the rows already on screen, with the error beside them. They are kept
  // here rather than read from the cache, which may have dropped the shorter list by then.
  const [shownRows, setShownRows] = useState<LeaderboardEntry[] | undefined>(undefined);
  if (query.data !== undefined && query.data !== shownRows) setShownRows(query.data);
  const previousRows = limitStep > 0 ? shownRows : undefined;
  const moreFailed = query.data === undefined && query.isError && previousRows !== undefined;
  const rows = query.data ?? (moreFailed ? previousRows : undefined);
  const entries = rows ?? [];
  // A shorter answer than asked for means every ranked driver is already listed.
  const canShowMore =
    limitStep < LIMIT_STEPS.length - 1 && !query.isPlaceholderData && entries.length >= limit;
  const loadingMore = query.isPlaceholderData;
  const offersMore = canShowMore || loadingMore || moreFailed;

  // "Show more" goes away with the last rows: the keyboard goes on from the line that says how many are shown.
  const shownCountRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (limitStep > 0 && !offersMore && shownCountRef.current) moveLostFocus(shownCountRef.current);
  }, [limitStep, offersMore]);

  const myEntry = entries.find((entry) => isOwnEntry(entry, myUserId)) ?? null;
  const podium = entries.slice(0, 3);
  const rest = entries.slice(3);

  return (
    <div className="mx-auto w-full max-w-4xl min-w-0 px-md py-lg text-on-background md:px-xl">
      <header className="mb-lg min-w-0">
        <p className="m-0 flex items-center gap-xs text-label-md font-semibold uppercase tracking-wider text-primary">
          <Icon name="leaderboard" className="text-[1rem] leading-none" />
          {t('gamification.eyebrow')}
        </p>
        <h1 className="m-0 mt-sm break-words text-headline-lg-mobile text-on-surface md:text-headline-lg">
          {t('leaderboard.title')}
        </h1>
        <p className="m-0 mt-xs text-body-md text-on-surface-variant">
          {t('leaderboard.description')}
        </p>
      </header>

      {query.isPending ? (
        <LeaderboardSkeleton />
      ) : rows === undefined ? (
        <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : entries.length === 0 ? (
        <EmptyState
          icon="leaderboard"
          title={t('leaderboard.emptyTitle')}
          description={t('leaderboard.emptyDescription')}
        />
      ) : (
        <div className="flex flex-col gap-lg">
          <YourStanding
            entry={myEntry}
            hasProgress={myProgress.data != null}
            shownCount={entries.length}
          />

          <Podium entries={podium} myUserId={myUserId} />

          {rest.length > 0 ? <RankingTable rows={rest} myUserId={myUserId} /> : null}

          <div className="flex flex-col items-center gap-sm">
            {moreFailed ? <FriendlyApiErrorMessage error={query.error} /> : null}
            {offersMore ? (
              <Button
                variant="secondary"
                onClick={() =>
                  moreFailed
                    ? void query.refetch()
                    : setLimitStep((step) => Math.min(step + 1, LIMIT_STEPS.length - 1))
                }
                busy={query.isFetching}
              >
                <Icon name="expand_more" className="text-[1.125rem] leading-none" />
                {loadingMore ? t('leaderboard.loading') : t('leaderboard.showMore')}
              </Button>
            ) : null}
            <p ref={shownCountRef} className="m-0 text-label-sm text-on-surface-variant">
              {t('leaderboard.showingTop', { limit: entries.length })}
            </p>
          </div>
        </div>
      )}

      <p className="m-0 mt-lg text-label-sm text-on-surface-variant">{t('leaderboard.footerNote')}</p>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Your standing                                                             */
/* ------------------------------------------------------------------------- */

function YourStanding({
  entry,
  hasProgress,
  shownCount,
}: {
  entry: LeaderboardEntry | null;
  hasProgress: boolean;
  shownCount: number;
}) {
  const { t } = useTranslation('parking');
  if (entry) {
    return (
      <Surface level="raised" className="rounded-3xl p-lg">
        <p className="m-0 mb-md flex items-center gap-xs text-label-md font-semibold uppercase tracking-wider text-primary">
          <Icon name="person_pin_circle" className="text-[1.125rem] leading-none" />
          {t('leaderboard.yourStanding')}
        </p>
        <div className="grid min-w-0 grid-cols-3 gap-sm tight:grid-cols-1 sm:gap-md">
          <MetricCard dense label={t('leaderboard.rank')} value={`#${entry.rank}`} icon="trophy" />
          <MetricCard dense label={t('leaderboard.points')} value={formatNumber(entry.totalPoints)} icon="stars" />
          <MetricCard dense label={t('leaderboard.level')} value={entry.currentLevel} icon="military_tech" />
        </div>
      </Surface>
    );
  }

  // Only make the honest "not ranked" claim once we actually know the caller id.
  if (!hasProgress) return null;

  return (
    <Surface level="flat" className="rounded-2xl p-md">
      <p className="m-0 flex items-center gap-sm text-body-md text-on-surface-variant">
        <Icon name="info" className="text-[1.125rem] leading-none text-primary" />
        {t('leaderboard.notRanked', { limit: shownCount })}
      </p>
    </Surface>
  );
}

/* ------------------------------------------------------------------------- */
/* Podium                                                                     */
/* ------------------------------------------------------------------------- */

function Podium({ entries, myUserId }: { entries: LeaderboardEntry[]; myUserId: string | null }) {
  const { t } = useTranslation('parking');
  // Display order puts 1st in the centre: [2nd, 1st, 3rd]. With fewer than three
  // entries we keep natural order and still render gracefully.
  const ordered = entries.length === 3 ? [entries[1]!, entries[0]!, entries[2]!] : entries;

  return (
    <section aria-label={t('leaderboard.podium')} className="flex items-end justify-center gap-sm tight:flex-col tight:items-stretch sm:gap-lg">
      {ordered.map((entry) => (
        <PodiumCard key={entry.userId} entry={entry} isMe={isOwnEntry(entry, myUserId)} />
      ))}
    </section>
  );
}

function PodiumCard({ entry, isMe }: { entry: LeaderboardEntry; isMe: boolean }) {
  const { t } = useTranslation('parking');
  const label = useAnonymousLabel(entry);
  const isFirst = entry.rank === 1;
  // Staggered podium heights (1st tallest).
  const padTop = entry.rank === 1 ? 'pt-lg' : entry.rank === 2 ? 'pt-md' : 'pt-sm';
  const avatarSize = isFirst ? 'h-20 w-20 text-title-lg' : 'h-16 w-16 text-title-md';

  return (
    <Surface
      level={isFirst ? 'raised' : 'card'}
      className={cn(
        'relative flex w-full max-w-[10rem] flex-col items-center gap-xs rounded-3xl px-sm pb-md text-center tight:max-w-none',
        // One below the other, the first place comes first.
        isFirst ? 'tight:order-first' : null,
        padTop,
        isMe ? 'ring-2 ring-primary' : null,
      )}
    >
      <div className="relative">
        <span
          className={cn(
            'flex shrink-0 items-center justify-center rounded-full bg-primary-container font-bold text-on-primary-container',
            avatarSize,
            PODIUM_RING[entry.rank],
          )}
          aria-hidden
        >
          {initialsFor(label)}
        </span>
        <span
          className={cn(
            'absolute -right-1 -top-1 flex h-7 w-7 items-center justify-center rounded-full text-label-md font-bold shadow-soft',
            MEDAL_CLASSES[entry.rank] ?? 'bg-surface-container-high text-on-surface-variant',
          )}
        >
          {entry.rank}
        </span>
      </div>

      <p className="m-0 mt-xs w-full break-words text-body-md font-semibold text-on-surface">
        {label}
        {isMe ? (
          <span className="ml-xs text-label-sm font-normal text-primary">{t('leaderboard.you')}</span>
        ) : null}
      </p>

      <p className="m-0 text-headline-md text-primary">{formatNumber(entry.totalPoints)}</p>
      <p className="m-0 text-label-sm uppercase tracking-wider text-on-surface-variant">
        {t('leaderboard.points')}
      </p>

      <SoftBadge tone="neutral">
        {t('leaderboard.levelLabel', { level: entry.currentLevel })}
      </SoftBadge>
    </Surface>
  );
}

/* ------------------------------------------------------------------------- */
/* Ranking table                                                             */
/* ------------------------------------------------------------------------- */

function RankingTable({ rows, myUserId }: { rows: LeaderboardEntry[]; myUserId: string | null }) {
  return (
    <Surface level="card" className="overflow-hidden rounded-3xl">
      <ol className="m-0 flex list-none flex-col p-0">
        {rows.map((entry) => (
          <LeaderboardRow key={entry.userId} entry={entry} isMe={isOwnEntry(entry, myUserId)} />
        ))}
      </ol>
    </Surface>
  );
}
