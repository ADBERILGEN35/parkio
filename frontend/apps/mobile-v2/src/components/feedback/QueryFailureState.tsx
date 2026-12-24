import type { FetchStatus } from '@tanstack/react-query';
import { EmptyState } from '@/components/ui/EmptyState';
import { useLoadedNews } from '@/hooks/useLoadedNews';
import { useSteadyFailure } from '@/hooks/useSteadyFailure';
import { useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';

/** What a screen shows for the query that feeds it (#677). */
export type QueryScreenState = 'loading' | 'offline' | 'error' | 'ready';

interface ScreenQuery {
  data: unknown;
  isError: boolean;
  fetchStatus: FetchStatus;
}

/**
 * Tells loading, offline, error and data apart for one query (#677).
 * - Data wins: a failed background refetch keeps the last data on screen.
 * - Without data, an error is an error.
 * - A query that started offline is paused, not loading: the client uses
 *   `networkMode: 'online'`, so it waits for a connection with `fetchStatus: 'paused'`.
 *   Shown as loading, its skeleton would never end; shown as data, it would look empty.
 */
export function queryScreenState(query: ScreenQuery): QueryScreenState {
  if (query.data !== undefined) return 'ready';
  if (query.isError) return 'error';
  if (query.fetchStatus === 'paused') return 'offline';
  return 'loading';
}

/**
 * What a page shows for the query that feeds it, or for several as one `state`, and what its
 * {@link QueryFailureState} needs. A failure stays while the app asks again by itself: the page does
 * not switch to its grey boxes and back, and the failure is said once. That the content has come
 * after all is said too.
 */
export function useQueryScreen(
  read: (ScreenQuery | { state: QueryScreenState }) & { error: unknown; refetch: () => unknown },
  /** What is on the screen: a change starts afresh. Null while another part of the page is. */
  shown: string | null = '',
) {
  const { state, error, retry } = useSteadyFailure(
    {
      state: 'state' in read ? read.state : queryScreenState(read),
      error: read.error,
      refetch: read.refetch,
    },
    shown,
  );
  useLoadedNews(state, shown);
  const failure: Omit<QueryFailureStateProps, 'title'> = {
    state: state === 'offline' ? 'offline' : 'error',
    error,
    onRetry: retry,
  };
  return { state, failure };
}

interface QueryFailureStateProps {
  state: 'offline' | 'error';
  error: unknown;
  /** What failed to load, e.g. "Bildirimleriniz yüklenemedi." */
  title: string;
  onRetry: () => void;
}

/**
 * The offline or error state of a screen whose data could not load, with a retry. A paused
 * query also reloads by itself when the connection returns.
 */
export function QueryFailureState({ state, error, title, onRetry }: QueryFailureStateProps) {
  const t = useT();
  if (state === 'offline') {
    return (
      <EmptyState
        // The pill that lies over every page says the title.
        spoken="body"
        title={t('common.offline')}
        body={t('common.offlineLoad')}
        ctaLabel={t('common.retry')}
        onCtaPress={onRetry}
      />
    );
  }
  const { message, traceId } = describeApiError(error, t);
  return (
    <EmptyState
      spoken
      title={title}
      body={traceId ? `${message} ${t('common.error.trace', { id: traceId })}` : message}
      ctaLabel={t('common.retry')}
      onCtaPress={onRetry}
    />
  );
}
