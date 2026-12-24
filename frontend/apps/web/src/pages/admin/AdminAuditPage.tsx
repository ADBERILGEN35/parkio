import type { AdminAuditResult } from '@parkio/types';
import { Button, Card, EmptyState, Input, LoadingState, PageShell, SoftBadge, cn } from '@parkio/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { adminKeys } from '@/data/keys';
import { formatInstantWithSeconds } from '@/lib/format';
import { AuditEventDetails } from './AuditEventDetails';
import { RefreshFailed } from './RefreshFailed';
import { auditActionLabel, auditResultLabel, auditRoleLabel, auditTargetLabel, isReadRefused } from './adminPageHelpers';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';

/** Typing pause after which the correlation id goes to the URL, and so to the server. */
const CORRELATION_SEARCH_DEBOUNCE_MS = 300;

/** The actor of a row that a command on the server's host wrote: no account, so nothing to link to. */
const NO_ACTOR_ID = '00000000-0000-0000-0000-000000000000';

function roleList(t: (key: string) => string, roles: string): string {
  return roles
    .split(',')
    .map((role) => auditRoleLabel(t, role.trim()))
    .join(', ');
}

/** An account in an audit row: by its address when the server names one, otherwise by its id. */
function AccountLink({ id, email }: { id: string; email: string | null | undefined }) {
  return (
    <Link
      to={`/admin/users/${id}`}
      title={id}
      className={cn('text-primary underline', !email && 'font-mono')}
    >
      {email ?? id}
    </Link>
  );
}

export function AdminAuditPage() {
  const { adminApi } = useParkioSdk();
  const { t } = useTranslation('admin');
  const [params, setParams] = useSearchParams();
  const page = Number(params.get('page') ?? '0') || 0;
  const correlationParam = params.get('correlationId') ?? '';
  const correlationId = correlationParam.trim();
  const result = (params.get('result') ?? '') as AdminAuditResult | '';
  const filtered = Boolean(result || correlationId);

  // The field's own text, and the text still waiting to reach the URL (null when none is). It
  // reaches the URL, and so the server, only once typing pauses: an exact-match search for every
  // prefix typed would just flash "no match" (#687 review).
  const [correlationInput, setCorrelationInput] = useState(correlationParam);
  const [pendingCorrelation, setPendingCorrelation] = useState<string | null>(null);
  const [shownParam, setShownParam] = useState(correlationParam);
  if (correlationParam !== shownParam) {
    // The URL's id changed (back, forward, a link, or the write below): show what it searches for,
    // and drop a write still waiting, so that it cannot undo the navigation.
    setShownParam(correlationParam);
    setCorrelationInput(correlationParam);
    setPendingCorrelation(null);
  }

  // Scheduled against the current params, and again whenever they change. A filter change or Back
  // during the wait is kept: the write adds the id to the URL as it is by then, and goes back to
  // the first page as every new search does. (setParams(fn) would hand fn the params of the render
  // that scheduled the write, not the latest ones.)
  useEffect(() => {
    if (pendingCorrelation === null) return undefined;
    const timer = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (pendingCorrelation) next.set('correlationId', pendingCorrelation);
      else next.delete('correlationId');
      next.set('page', '0');
      setPendingCorrelation(null);
      setParams(next);
    }, CORRELATION_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [pendingCorrelation, params, setParams]);

  function changeCorrelation(value: string) {
    setCorrelationInput(value);
    // Back to the id the URL already searches for: nothing left to write.
    setPendingCorrelation(value === correlationParam ? null : value);
  }

  const query = useQuery({
    queryKey: adminKeys.audit(page, result, correlationId),
    // The list and its buttons stay while the next page or search loads, and the keyboard with them.
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminApi.listAuditEvents({
        page,
        size: 25,
        // Protocol enum SUCCESS/FAILURE stays as API filter value.
        result: result || undefined,
        // auth-service matches it across the whole log before paging, not just this page.
        correlationId: correlationId || undefined,
        sort: 'occurredAt,desc',
      }),
  });

  return (
    <PageShell title={t('audit.title')}>
      <p className="mb-lg mt-0 text-body-md text-on-surface-variant">{t('audit.subtitle')}</p>
      <Card title={t('audit.filters')}>
        <div className="flex flex-col gap-sm md:flex-row md:items-end">
          <label>
            <span className="mb-xs block text-label-md font-semibold">{t('audit.resultLabel')}</span>
            <select
              className="h-11 max-w-full rounded-md border border-control-border bg-surface px-sm"
              value={result}
              onChange={(e) => {
                const next = new URLSearchParams(params);
                if (e.target.value) next.set('result', e.target.value);
                else next.delete('result');
                next.set('page', '0');
                setParams(next);
              }}
            >
              <option value="">{t('audit.resultAll')}</option>
              <option value="SUCCESS">{t('audit.resultSuccess')}</option>
              <option value="FAILURE">{t('audit.resultFailure')}</option>
            </select>
          </label>
          <div className="min-w-0 flex-1">
            <Input
              label={t('audit.correlationLabel')}
              value={correlationInput}
              onChange={(e) => changeCorrelation(e.target.value)}
              placeholder={t('audit.correlationPlaceholder')}
            />
          </div>
        </div>
      </Card>

      <Card title={t('audit.events')} className="mt-lg">
        <RefreshFailed query={query} className="mb-md" />
        {query.isPending || (query.isPlaceholderData && query.data.content.length === 0) ? (
          <LoadingState label={t('common:actions.loading')} />
        ) : query.data === undefined || isReadRefused(query.error) ? (
          <RetryableErrorAlert error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
        ) : query.data.content.length === 0 && page > 0 && query.data.totalElements > 0 ? (
          // A page past the last one (an old link or `?page=`): offer the last page instead.
          <EmptyState
            title={t('users.pagination.beyondLast')}
            action={
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  const next = new URLSearchParams(params);
                  next.set('page', String(Math.max(query.data.totalPages - 1, 0)));
                  setParams(next);
                }}
              >
                {t('users.pagination.lastPage')}
              </Button>
            }
          />
        ) : query.data.content.length === 0 ? (
          filtered ? (
            <EmptyState title={t('audit.noMatchTitle')} description={t('audit.noMatchDescription')} />
          ) : (
            <EmptyState title={t('audit.emptyTitle')} description={t('audit.emptyDescription')} />
          )
        ) : (
          <>
            <ul className="m-0 list-none space-y-sm p-0">
              {query.data.content
                .map((event) => (
                  <li
                    key={event.id}
                    // A reason may be 512 characters without a space: it wraps inside the row.
                    className="break-words rounded-md border border-outline-variant/40 px-sm py-sm text-body-md"
                  >
                    <div className="flex flex-wrap items-center gap-sm">
                      <span className="font-semibold">{auditActionLabel(t, event.actionType)}</span>
                      <SoftBadge tone={event.result === 'SUCCESS' ? 'success' : 'danger'}>
                        {auditResultLabel(t, event.result)}
                      </SoftBadge>
                    </div>
                    <div className="mt-xs text-on-surface-variant">
                      {formatInstantWithSeconds(event.occurredAt)} · {t('audit.actorLabel')}{' '}
                      {event.actorUserId === NO_ACTOR_ID ? (
                        roleList(t, event.actorRoles)
                      ) : (
                        <>
                          <AccountLink id={event.actorUserId} email={event.actorEmail} />{' '}
                          ({roleList(t, event.actorRoles)})
                        </>
                      )}
                    </div>
                    <div className="text-on-surface-variant">
                      {t('audit.targetLabel')} {auditTargetLabel(t, event.targetResourceType)}
                      {event.targetResourceId ? (
                        <>
                          {' '}
                          {event.targetResourceType === 'AuthUser' ? (
                            <AccountLink id={event.targetResourceId} email={event.targetEmail} />
                          ) : (
                            <span className="font-mono">{event.targetResourceId}</span>
                          )}
                        </>
                      ) : null}
                      {event.reason ? ` · ${event.reason}` : ''}
                    </div>
                    <AuditEventDetails event={event} />
                  </li>
                ))}
            </ul>
            <div className="mt-md flex justify-between tight:flex-wrap">
              <Button
                type="button"
                variant="ghost"
                // Not `disabled`: the press that leads to the first or last page would lose the keyboard.
                aria-disabled={page <= 0}
                onClick={() => {
                  const next = new URLSearchParams(params);
                  next.set('page', String(page - 1));
                  setParams(next);
                }}
              >
                {t('common.previous')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                aria-disabled={page + 1 >= query.data.totalPages}
                onClick={() => {
                  const next = new URLSearchParams(params);
                  next.set('page', String(page + 1));
                  setParams(next);
                }}
              >
                {t('common.next')}
              </Button>
            </div>
          </>
        )}
      </Card>
    </PageShell>
  );
}
