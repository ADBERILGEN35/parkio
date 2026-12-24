import { isClosedModerationStatus } from '@parkio/types';
import { useQueries } from '@tanstack/react-query';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { moderationKeys } from '@/data/keys';
import { formatNumber } from '@/lib/format';
import type { ModerationSection } from '../ModerationPage.sections';
import { isReadRefused } from './adminPageHelpers';

/** The case and appeal lists name no total: this many rows are asked for, and a full answer may go on. */
const COUNTED_ROWS = 50;
/** parking-service answers with this many spots for review at most, and does not say when it left some out. */
const REVIEW_QUEUE_MAX = 100;

const POLL_MS = 60_000;
const POLL_AFTER_ERROR_MS = 5 * 60_000;

/** How much waits: exactly `count`, or, with `orMore`, at least that much. */
export interface WaitingCount {
  count: number;
  orMore: boolean;
}

const counted = (rows: readonly unknown[], limit: number): WaitingCount => ({
  count: rows.length,
  orMore: rows.length >= limit,
});

export function waitingText({ count, orMore }: WaitingCount): string {
  return `${formatNumber(count)}${orMore ? '+' : ''}`;
}

/**
 * What waits for a decision of the staff, by list of the moderation page. Only the numbers are kept. Each is
 * stored under the key of its list, so what refreshes the list after a decision refreshes the number too.
 */
export function useWaitingWork() {
  const { moderationApi, parkingApi } = useParkioSdk();
  const reads: {
    section: ModerationSection;
    queryKey: readonly unknown[];
    queryFn: (context: { signal: AbortSignal }) => Promise<WaitingCount>;
  }[] = [
    {
      section: 'spot-reviews',
      queryKey: [...moderationKeys.spotReviewQueue(), 'waiting'],
      queryFn: async ({ signal }) => counted(await parkingApi.getSpotReviewQueue({ signal }), REVIEW_QUEUE_MAX),
    },
    {
      section: 'cases',
      queryKey: moderationKeys.cases('waiting'),
      // Without a status: a case that somebody took is "In review" and still waits. The server lists the
      // undecided ones first.
      queryFn: async ({ signal }) => {
        const rows = await moderationApi.getModerationCases(undefined, { page: 0, size: COUNTED_ROWS }, { signal });
        return counted(rows.filter((row) => !isClosedModerationStatus(row.status)), COUNTED_ROWS);
      },
    },
    {
      section: 'appeals',
      queryKey: moderationKeys.appeals('waiting'),
      queryFn: async ({ signal }) =>
        counted(
          await moderationApi.getModerationAppeals({ status: 'OPEN', page: 0, size: COUNTED_ROWS }, { signal }),
          COUNTED_ROWS,
        ),
    },
  ];
  const results = useQueries({
    queries: reads.map(({ queryKey, queryFn }) => ({
      queryKey,
      queryFn,
      refetchInterval: (query: { state: { status: string } }) =>
        query.state.status === 'error' ? POLL_AFTER_ERROR_MS : POLL_MS,
    })),
  });
  return reads.map(({ section }, index) => {
    const query = results[index]!;
    // A list that never loaded is pending again while it is read once more: that it failed still stands.
    const loading = query.isPending && query.errorUpdateCount === 0;
    return {
      section,
      query,
      loading,
      failed: !loading && !query.isSuccess,
      // A read that was refused for good says nothing any longer; after another failure the last number stands.
      waiting: isReadRefused(query.error) ? undefined : query.data,
    };
  });
}
