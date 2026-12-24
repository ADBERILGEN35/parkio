import { AUTH_USER_STATUSES, type AuthUserStatus } from '@parkio/types';
import { Button, Card, EmptyState, Input, LoadingState, PageShell, SoftBadge } from '@parkio/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { adminKeys } from '@/data/keys';
import { formatInstant } from '@/lib/format';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';
import { RefreshFailed } from './RefreshFailed';
import { isReadRefused } from './adminPageHelpers';

/** The search waits for a pause in typing before it asks auth-service. */
const SEARCH_DEBOUNCE_MS = 300;

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** A pasted user id: auth-service searches by e-mail only, so an id opens that user's page. */
const USER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "All statuses", then every account status, so that the filter can select each one (#809). */
const STATUSES: Array<AuthUserStatus | ''> = ['', ...AUTH_USER_STATUSES];

function statusLabel(t: (key: string) => string, status: AuthUserStatus | ''): string {
  if (!status) return t('status.all');
  return t(`status.${status}`);
}

function roleLabel(t: (key: string) => string, role: string): string {
  const key = `roles.${role}`;
  const translated = t(key);
  return translated === key ? role : translated;
}

export function AdminUsersPage() {
  const { adminApi } = useParkioSdk();
  const { t } = useTranslation('admin');
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const q = params.get('q') ?? '';
  const status = (params.get('status') ?? '') as AuthUserStatus | '';
  const page = Number(params.get('page') ?? '0') || 0;
  // What is typed; it reaches the address (and the request) after a pause, with page 0 at the
  // same moment, so no request is sent for the old search on the first page.
  const [draft, setDraft] = useState(q);
  const searchedDraft = useDebouncedValue(draft, SEARCH_DEBOUNCE_MS);
  const latest = useRef({ q, params, setParams });
  latest.current = { q, params, setParams };
  useEffect(() => setDraft(q), [q]);
  useEffect(() => {
    const current = latest.current;
    if (searchedDraft === current.q) return;
    const merged = new URLSearchParams(current.params);
    if (searchedDraft) merged.set('q', searchedDraft);
    else merged.delete('q');
    merged.set('page', '0');
    current.setParams(merged, { replace: true });
  }, [searchedDraft]);

  const query = useQuery({
    queryKey: adminKeys.users(q, status, page),
    // The table stays while the next page or search loads.
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminApi.listUsers({
        q: q || undefined,
        status: status || undefined,
        page,
        size: 20,
        sort: 'createdAt,desc',
      }),
  });

  function update(next: Record<string, string>) {
    const merged = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (!v) merged.delete(k);
      else merged.set(k, v);
    }
    if (!('page' in next)) merged.set('page', '0');
    setParams(merged);
  }

  return (
    <PageShell title={t('users.title')}>
      <p className="mb-lg mt-0 text-body-md text-on-surface-variant">{t('users.subtitle')}</p>
      <Card title={t('users.filters')}>
        <div className="flex flex-col gap-sm md:flex-row md:flex-wrap md:items-end">
          <div className="min-w-0 flex-1 md:basis-64">
            <Input
              label={t('users.searchLabel')}
              value={draft}
              onChange={(e) => {
                const id = e.target.value.trim();
                if (USER_ID_PATTERN.test(id)) {
                  navigate(`/admin/users/${id.toLowerCase()}`);
                  return;
                }
                setDraft(e.target.value);
              }}
              placeholder={t('users.searchPlaceholder')}
            />
          </div>
          <label>
            <span className="mb-xs block text-label-md font-semibold">{t('users.statusLabel')}</span>
            <select
              className="h-11 max-w-full rounded-md border border-control-border bg-surface px-sm text-body-md"
              value={status}
              onChange={(e) => update({ status: e.target.value })}
            >
              {STATUSES.map((s) => (
                <option key={s || 'all'} value={s}>
                  {statusLabel(t, s)}
                </option>
              ))}
            </select>
          </label>
          <Button type="button" variant="ghost" onClick={() => setParams(new URLSearchParams())}>
            {t('common.reset')}
          </Button>
        </div>
      </Card>

      <Card title={t('users.accounts')} className="mt-lg">
        <RefreshFailed query={query} className="mb-md" />
        {query.isPending ? (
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
                onClick={() => update({ page: String(Math.max(query.data.totalPages - 1, 0)) })}
              >
                {t('users.pagination.lastPage')}
              </Button>
            }
          />
        ) : query.data.content.length === 0 ? (
          <EmptyState title={t('users.emptyTitle')} description={t('users.emptyDescription')} />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] border-collapse text-left text-body-md">
                <thead>
                  <tr className="border-b border-outline-variant/50 text-label-md uppercase tracking-wide text-on-surface-variant">
                    <th className="px-sm py-xs font-semibold">{t('users.table.email')}</th>
                    <th className="px-sm py-xs font-semibold">{t('users.table.status')}</th>
                    <th className="px-sm py-xs font-semibold">{t('users.table.verified')}</th>
                    <th className="px-sm py-xs font-semibold">{t('users.table.roles')}</th>
                    <th className="px-sm py-xs font-semibold">{t('users.table.sessions')}</th>
                    <th className="px-sm py-xs font-semibold">{t('users.table.created')}</th>
                  </tr>
                </thead>
                <tbody>
                  {query.data.content.map((user) => (
                    <tr key={user.id} className="border-b border-outline-variant/30">
                      <td className="px-sm py-sm">
                        <Link
                          className="font-medium text-primary no-underline hover:underline"
                          to={`/admin/users/${user.id}`}
                          // The user page's way back keeps this search, filter and page.
                          state={{ usersSearch: `?${params.toString()}` }}
                        >
                          {user.email}
                        </Link>
                        <div className="font-mono text-body-md text-on-surface-variant">{user.id}</div>
                      </td>
                      <td className="px-sm py-sm">
                        <SoftBadge tone={user.status === 'ACTIVE' ? 'success' : 'warning'}>
                          {statusLabel(t, user.status)}
                        </SoftBadge>
                      </td>
                      <td className="px-sm py-sm">{user.emailVerified ? t('common.yes') : t('common.no')}</td>
                      <td className="px-sm py-sm">{user.roles.map((role) => roleLabel(t, role)).join(', ')}</td>
                      <td className="px-sm py-sm">{user.activeSessionCount}</td>
                      <td className="px-sm py-sm">{formatInstant(user.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-md flex items-center justify-between gap-sm tight:flex-wrap">
              <p className="m-0 text-body-md text-on-surface-variant">
                {t('users.pagination.summary', {
                  page: query.data.page + 1,
                  totalPages: Math.max(query.data.totalPages, 1),
                  total: query.data.totalElements,
                })}
              </p>
              <div className="flex gap-xs tight:flex-wrap">
                <Button
                  type="button"
                  variant="ghost"
                  // Not `disabled`: the press that leads to the first or last page would lose the keyboard.
                  aria-disabled={page <= 0}
                  onClick={() => update({ page: String(page - 1) })}
                >
                  {t('common.previous')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  aria-disabled={page + 1 >= query.data.totalPages}
                  onClick={() => update({ page: String(page + 1) })}
                >
                  {t('common.next')}
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>
    </PageShell>
  );
}
