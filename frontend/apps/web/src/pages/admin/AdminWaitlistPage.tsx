import type { WaitlistSubscriptionStatus } from '@parkio/types';
import { Button, Card, EmptyState, Input, LoadingState, PageShell, SoftBadge } from '@parkio/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { useSignedInAccount } from '@/data/hooks/useAccountMutation';
import { adminKeys } from '@/data/keys';
import { formatInstant as formatAppInstant } from '@/lib/format';
import { fromLocalDateTimeInput, toLocalDateTimeInput } from '@/lib/localDateTimeInput';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';
import { RefreshFailed } from './RefreshFailed';
import { WaitlistRemovalCard } from './WaitlistRemovalCard';
import { isReadRefused } from './adminPageHelpers';

const STATUSES: Array<WaitlistSubscriptionStatus | ''> = [
  '',
  'PENDING',
  'CONFIRMED',
  'WITHDRAWN',
];

function formatInstant(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  if (Number.isNaN(new Date(value).getTime())) return fallback;
  return formatAppInstant(value);
}

/** A range whose start is after its end can match nothing. */
function impossibleRange(from: string, to: string): boolean {
  return Boolean(from && to) && Date.parse(from) > Date.parse(to);
}

/** The server always writes the header line; a file with nothing after it holds no subscription. */
function csvHasRows(csv: string): boolean {
  return csv.split(/\r?\n/).filter((line) => line.trim() !== '').length > 1;
}

const UTF8_BOM = '\uFEFF';

function downloadCsv(filename: string, csv: string) {
  // The server starts the CSV with a UTF-8 BOM for spreadsheet clients, but decoding the
  // response as text drops it. Put it back once, so the saved file starts with EF BB BF.
  const content = csv.startsWith(UTF8_BOM) ? csv : UTF8_BOM + csv;
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

/**
 * Operator visibility for registration notification-list subscriptions.
 * These are not application accounts — confirmations do not open product login.
 */
export function AdminWaitlistPage() {
  const { waitlistApi } = useParkioSdk();
  const { t, i18n } = useTranslation('admin');
  const [params, setParams] = useSearchParams();
  const { isStillSignedIn } = useSignedInAccount();
  const [exportError, setExportError] = useState<unknown>(null);
  const [exporting, setExporting] = useState(false);
  const [exportTruncation, setExportTruncation] = useState<{ matching: number; limit: number } | null>(null);
  const [exportEmpty, setExportEmpty] = useState(false);
  const [confirmedFrom, setConfirmedFrom] = useState('');
  const [confirmedTo, setConfirmedTo] = useState('');

  const status = (params.get('status') ?? '') as WaitlistSubscriptionStatus | '';
  const createdFrom = params.get('createdFrom') ?? '';
  const createdTo = params.get('createdTo') ?? '';
  const page = Number(params.get('page') ?? '0') || 0;
  const createdRangeInvalid = impossibleRange(createdFrom, createdTo);
  const confirmedRangeInvalid = impossibleRange(confirmedFrom, confirmedTo);

  const summaryQuery = useQuery({
    queryKey: adminKeys.waitlistSummary(),
    queryFn: () => waitlistApi.adminSummary(),
  });

  const listQuery = useQuery({
    queryKey: adminKeys.waitlist(status, createdFrom, createdTo, page),
    // The list and its buttons stay while the next page or search loads, and the keyboard with them.
    placeholderData: keepPreviousData,
    queryFn: () =>
      waitlistApi.adminList({
        status: status || undefined,
        createdFrom: createdFrom || undefined,
        createdTo: createdTo || undefined,
        page,
        size: 20,
      }),
    enabled: !createdRangeInvalid,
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

  async function onExportConfirmed() {
    setExportError(null);
    setExportTruncation(null);
    setExportEmpty(false);
    if (confirmedRangeInvalid) return;
    setExporting(true);
    try {
      const result = await waitlistApi.exportConfirmedCsv({
        confirmedFrom: confirmedFrom || undefined,
        confirmedTo: confirmedTo || undefined,
        // The server separates the columns as spreadsheets in this language expect.
        lang: i18n.language,
      });
      // The file holds people's addresses: it is only for the administrator who asked, on whatever page by now.
      if (!isStillSignedIn()) return;
      // The row count, when the server sends it, decides; otherwise the file's own lines do.
      const empty =
        !result.truncated &&
        (result.matchingRows !== undefined ? result.matchingRows === 0 : !csvHasRows(result.csv));
      if (empty) {
        setExportEmpty(true);
        return;
      }
      downloadCsv('parkio-waitlist-confirmed.csv', result.csv);
      if (result.truncated) {
        setExportTruncation({ matching: result.matchingRows ?? 0, limit: result.rowLimit ?? 0 });
      }
    } catch (error) {
      setExportError(error);
    } finally {
      setExporting(false);
    }
  }

  return (
    <PageShell title={t('waitlist.title')}>
      <p className="mb-lg mt-0 text-body-md text-on-surface-variant">{t('waitlist.subtitle')}</p>
      <p className="mb-lg mt-0 text-body-md text-on-surface-variant">{t('waitlist.distinction')}</p>

      <Card title={t('waitlist.countsTitle')} className="mb-lg">
        <p className="mb-sm mt-0 text-body-md text-on-surface-variant">{t('waitlist.countsNote')}</p>
        <RefreshFailed query={summaryQuery} className="mb-md" />
        {summaryQuery.isPending ? (
          <LoadingState label={t('common:actions.loading')} />
        ) : summaryQuery.data === undefined || isReadRefused(summaryQuery.error) ? (
          <RetryableErrorAlert
            error={summaryQuery.error}
            onRetry={summaryQuery.refetch}
            retrying={summaryQuery.isFetching}
          />
        ) : (
          <div className="flex flex-wrap gap-md">
            <SoftBadge>{t('waitlist.counts.pending', { count: summaryQuery.data.pending })}</SoftBadge>
            <SoftBadge>{t('waitlist.counts.confirmed', { count: summaryQuery.data.confirmed })}</SoftBadge>
            <SoftBadge>{t('waitlist.counts.withdrawn', { count: summaryQuery.data.withdrawn })}</SoftBadge>
            <SoftBadge>{t('waitlist.counts.total', { count: summaryQuery.data.total })}</SoftBadge>
          </div>
        )}
      </Card>

      <WaitlistRemovalCard />

      <Card title={t('waitlist.filters')}>
        <div className="flex flex-col gap-sm md:flex-row md:flex-wrap md:items-end">
          <label>
            <span className="mb-xs block text-label-md font-semibold">{t('waitlist.statusLabel')}</span>
            <select
              className="h-11 max-w-full rounded-md border border-control-border bg-surface px-sm text-body-md"
              value={status}
              onChange={(e) => update({ status: e.target.value })}
            >
              {STATUSES.map((s) => (
                <option key={s || 'all'} value={s}>
                  {s ? t(`waitlist.status.${s}`) : t('waitlist.status.all')}
                </option>
              ))}
            </select>
          </label>
          <div>
            <Input
              label={t('waitlist.createdFrom')}
              type="datetime-local"
              value={toLocalDateTimeInput(createdFrom)}
              onChange={(e) =>
                update({
                  createdFrom: fromLocalDateTimeInput(e.target.value),
                })
              }
            />
          </div>
          <div>
            <Input
              label={t('waitlist.createdTo')}
              type="datetime-local"
              value={toLocalDateTimeInput(createdTo)}
              onChange={(e) =>
                update({
                  createdTo: fromLocalDateTimeInput(e.target.value),
                })
              }
            />
          </div>
          <Button type="button" variant="ghost" onClick={() => setParams(new URLSearchParams())}>
            {t('common.reset')}
          </Button>
        </div>
        <div className="mt-md flex flex-col gap-sm md:flex-row md:flex-wrap md:items-end">
          <div>
            <Input
              label={t('waitlist.confirmedFrom')}
              type="datetime-local"
              value={toLocalDateTimeInput(confirmedFrom)}
              onChange={(e) => setConfirmedFrom(fromLocalDateTimeInput(e.target.value))}
            />
          </div>
          <div>
            <Input
              label={t('waitlist.confirmedTo')}
              type="datetime-local"
              value={toLocalDateTimeInput(confirmedTo)}
              onChange={(e) => setConfirmedTo(fromLocalDateTimeInput(e.target.value))}
            />
          </div>
          <Button
            type="button"
            onClick={() => void onExportConfirmed()}
            disabled={confirmedRangeInvalid}
            busy={exporting}
          >
            {exporting ? t('waitlist.exporting') : t('waitlist.exportConfirmed')}
          </Button>
        </div>
        {confirmedRangeInvalid ? (
          <p role="alert" className="mb-0 mt-sm text-body-md text-error">
            {t('waitlist.rangeInvalid')}
          </p>
        ) : null}
        {exportEmpty ? (
          <p role="status" className="mb-0 mt-sm text-body-md font-semibold text-on-surface">
            {t('waitlist.exportEmpty')}
          </p>
        ) : null}
        {exportError ? (
          <div className="mt-sm">
            <FriendlyApiErrorMessage error={exportError} />
          </div>
        ) : null}
        {exportTruncation ? (
          <p role="status" className="mb-0 mt-sm text-body-md font-semibold text-on-surface">
            {t('waitlist.exportTruncated', exportTruncation)}
          </p>
        ) : null}
        <p className="mb-0 mt-sm text-body-md text-on-surface-variant">{t('waitlist.exportNote')}</p>
      </Card>

      <Card title={t('waitlist.subscriptions')} className="mt-lg">
        <RefreshFailed query={listQuery} className="mb-md" />
        {createdRangeInvalid ? (
          <p role="alert" className="m-0 text-body-md text-error">
            {t('waitlist.rangeInvalid')}
          </p>
        ) : listQuery.isPending || (listQuery.isPlaceholderData && listQuery.data.content.length === 0) ? (
          <LoadingState label={t('common:actions.loading')} />
        ) : listQuery.data === undefined || isReadRefused(listQuery.error) ? (
          <RetryableErrorAlert error={listQuery.error} onRetry={listQuery.refetch} retrying={listQuery.isFetching} />
        ) : listQuery.data.content.length === 0 && page > 0 && listQuery.data.totalElements > 0 ? (
          // A page past the last one (an old link, or the last row changed status): offer the last page.
          <EmptyState
            title={t('users.pagination.beyondLast')}
            action={
              <Button
                type="button"
                variant="secondary"
                onClick={() => update({ page: String(Math.max(listQuery.data.totalPages - 1, 0)) })}
              >
                {t('users.pagination.lastPage')}
              </Button>
            }
          />
        ) : listQuery.data.content.length === 0 ? (
          <EmptyState title={t('waitlist.emptyTitle')} description={t('waitlist.emptyDescription')} />
        ) : (
          <>
            {/* Scrolls sideways on a phone and holds no link, so it takes the focus and the arrow keys itself. */}
            <div
              role="region"
              aria-label={t('waitlist.subscriptions')}
              tabIndex={0}
              className="overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            >
              <table className="w-full min-w-[45rem] border-collapse text-left text-body-md">
                <thead>
                  <tr className="border-b border-outline-variant/50 text-label-md uppercase tracking-wide text-on-surface-variant">
                    <th className="px-sm py-xs font-semibold">{t('waitlist.table.fullName')}</th>
                    <th className="px-sm py-xs font-semibold">{t('waitlist.table.email')}</th>
                    <th className="px-sm py-xs font-semibold">{t('waitlist.table.status')}</th>
                    <th className="px-sm py-xs font-semibold">{t('waitlist.table.locale')}</th>
                    <th className="px-sm py-xs font-semibold">{t('waitlist.table.source')}</th>
                    <th className="px-sm py-xs font-semibold">{t('waitlist.table.created')}</th>
                    <th className="px-sm py-xs font-semibold">{t('waitlist.table.confirmed')}</th>
                    <th className="px-sm py-xs font-semibold">{t('waitlist.table.withdrawn')}</th>
                  </tr>
                </thead>
                <tbody>
                  {listQuery.data.content.map((row) => (
                    <tr key={row.id} className="border-b border-outline-variant/30">
                      <td className="px-sm py-sm font-medium">
                        {row.fullName?.trim()
                          ? row.fullName
                          : t('waitlist.table.nameNotProvided')}
                      </td>
                      <td className="px-sm py-sm font-medium">{row.email}</td>
                      <td className="px-sm py-sm">
                        <SoftBadge>{t(`waitlist.status.${row.status}`)}</SoftBadge>
                      </td>
                      <td className="px-sm py-sm">{row.locale || t('common.na')}</td>
                      <td className="px-sm py-sm">
                        {row.source ? row.source : t('waitlist.sourceUnknown')}
                      </td>
                      <td className="px-sm py-sm">{formatInstant(row.createdAt, t('common.na'))}</td>
                      <td className="px-sm py-sm">{formatInstant(row.confirmedAt, t('common.na'))}</td>
                      <td className="px-sm py-sm">{formatInstant(row.withdrawnAt, t('common.na'))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-md flex items-center justify-between gap-sm tight:flex-wrap">
              <Button
                type="button"
                variant="ghost"
                // Not `disabled`: the press that leads to the first or last page would lose the keyboard.
                aria-disabled={page <= 0}
                onClick={() => update({ page: String(page - 1) })}
              >
                {t('common.previous')}
              </Button>
              <span className="text-body-md text-on-surface-variant">
                {t('waitlist.pageLabel', {
                  page: listQuery.data.page + 1,
                  pages: Math.max(listQuery.data.totalPages, 1),
                  total: listQuery.data.totalElements,
                })}
              </span>
              <Button
                type="button"
                variant="ghost"
                aria-disabled={page + 1 >= listQuery.data.totalPages}
                onClick={() => update({ page: String(page + 1) })}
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
