import type { FetchStatus } from '@tanstack/react-query';
import { EmptyState } from '@/components/ui/EmptyState';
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
 * The offline or error state of a screen whose data could not load, with a retry. A paused
 * query also reloads by itself when the connection returns.
 */
export function QueryFailureState({
  state,
  error,
  title,
  onRetry,
}: {
  state: 'offline' | 'error';
  error: unknown;
  /** What failed to load, e.g. "Bildirimleriniz yüklenemedi." */
  title: string;
  onRetry: () => void;
}) {
  const t = useT();
  if (state === 'offline') {
    return (
      <EmptyState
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
      title={title}
      body={traceId ? `${message} ${t('common.error.trace', { id: traceId })}` : message}
      ctaLabel={t('common.retry')}
      onCtaPress={onRetry}
    />
  );
}
