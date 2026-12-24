import { isParkioApiError } from '@parkio/api-client';
import { MODERATION_TARGET_TYPES, hasAdminRole, type ModerationReport } from '@parkio/types';
import { Button, Card, Icon, LoadingState } from '@parkio/ui';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import i18n from 'i18next';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { moderationKeys } from '@/data/keys';
import { formatInstant } from '@/lib/format';
import { ERASED_USER_SENTINEL } from './ModerationPage.actions';

/** Reports per page in the list of reports without a case. */
const STAFF_REPORTS_PAGE_SIZE = 50;
/**
 * moderation-service's default page size for a case's reports. The first page is asked without
 * parameters (the server's default); a full page means there may be more.
 */
const CASE_REPORTS_PAGE_SIZE = 200;

/** One report as the page shows it; built from a response that may carry more or fewer fields. */
interface StaffReport {
  id: string;
  reporterUserId: string | null;
  reason: string;
  description: string | null;
  caseId: string | null;
  targetType: string | null;
  targetId: string | null;
  createdAt: string | null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** Keeps the reports that have an id; unknown fields are ignored, missing ones become null. */
function normalizeStaffReports(raw: unknown): StaffReport[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Partial<Record<keyof ModerationReport, unknown>>;
    const id = text(record.id);
    if (!id) return [];
    return [
      {
        id,
        reporterUserId: text(record.reporterUserId),
        reason: text(record.reason) ?? '',
        description: text(record.description),
        caseId: text(record.caseId),
        targetType: text(record.targetType),
        targetId: text(record.targetId),
        createdAt: text(record.createdAt),
      },
    ];
  });
}

/** Codes of a 404 that names no domain reason: the route itself is missing. */
const ROUTE_MISSING_CODES = new Set(['', 'NOT_FOUND', 'UNKNOWN_ERROR']);

/**
 * Whether the route itself is missing: an older moderation-service answers a read it does not know 404
 * with no domain code, and `GET /moderation/reports` 405 (it only takes POST there). Only then is
 * the section left out; every other failure (an outage too) is shown with a retry.
 */
export function isStaffReadUnavailable(error: unknown): boolean {
  if (!isParkioApiError(error)) return false;
  if (error.status === 405) return true;
  return error.status === 404 && ROUTE_MISSING_CODES.has(error.code ?? '');
}

/**
 * A failed read with the way to ask again. `retryRef` lets a paging click that failed put the
 * keyboard on the retry, since the button it came from is gone.
 */
function ReadError({
  error,
  onRetry,
  retryRef,
  focusRetry = false,
}: {
  error: unknown;
  onRetry: () => void;
  retryRef?: RefObject<HTMLButtonElement | null>;
  focusRetry?: boolean;
}) {
  const { t } = useTranslation('moderation');
  const ownRef = useRef<HTMLButtonElement>(null);
  const ref = retryRef ?? ownRef;
  useEffect(() => {
    if (focusRetry) ref.current?.focus();
    // Only when it first appears: a later re-render must not pull the focus back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="flex flex-col items-start gap-xs">
      <FriendlyApiErrorMessage error={error} />
      <Button ref={ref} variant="ghost" onClick={onRetry}>
        {t('common:actions.retry')}
      </Button>
    </div>
  );
}

/** Whose case a refusal of the reports read names: the caller's own spot or own account. */
export type OwnCase = 'spot' | 'account';

export function ownCaseOf(error: unknown): OwnCase | null {
  if (!isParkioApiError(error) || error.status !== 403) return null;
  if (error.code === 'OWN_SPOT_DECISION') return 'spot';
  if (error.code === 'OWN_CASE_DECISION') return 'account';
  return null;
}

/**
 * A staff member or user named by account id: "you" for the signed-in account, otherwise the
 * first eight characters, linked to the admin user page for an admin.
 */
export function AccountRef({ userId }: { userId: string }) {
  const { t } = useTranslation('moderation');
  const ownId = useAuthStore((s) => s.user?.id);
  const admin = hasAdminRole(useAuthStore((s) => s.roles));
  if (userId === ownId) return <span>{t('people.you')}</span>;
  if (userId === ERASED_USER_SENTINEL) return <span>{t('people.erased')}</span>;
  const short = `${userId.slice(0, 8)}…`;
  return admin ? (
    <Link
      to={`/admin/users/${userId}`}
      title={userId}
      aria-label={t('people.openAccount', { id: short })}
      className="font-mono text-primary hover:underline"
    >
      {short}
    </Link>
  ) : (
    <span className="font-mono" title={userId}>
      {short}
    </span>
  );
}

export function reasonLabel(t: (key: string) => string, reason: string): string {
  const key = `reason.${reason}`;
  const translated = t(key);
  return translated !== key ? translated : i18n.t('common:unknownEnum');
}

/** Focuses row `index` of a report list: where keyboard focus goes after a page loads. */
function focusRow(list: RefObject<HTMLUListElement | null>, index: number) {
  list.current?.querySelectorAll<HTMLLIElement>(':scope > li')[index]?.focus();
}

/** What a report is about, with the way there. */
function ReportTarget({ type, id }: { type: string; id: string }) {
  const { t } = useTranslation('moderation');
  const known = MODERATION_TARGET_TYPES.find((value) => value === type);
  return (
    <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
      {known ? t(`targetType.${known}`) : i18n.t('common:unknownEnum')}:{' '}
      {known === 'PARKING_SPOT' ? (
        <Link to={`/spots/${id}`} className="break-all font-mono text-primary hover:underline">
          {id}
        </Link>
      ) : known === 'USER' ? (
        <AccountRef userId={id} />
      ) : (
        <span className="break-all font-mono">{id}</span>
      )}
    </p>
  );
}

function ReportList({
  reports,
  listRef,
  showTarget = false,
}: {
  reports: StaffReport[];
  listRef?: RefObject<HTMLUListElement | null>;
  /** Names what each report is about, where no case does. */
  showTarget?: boolean;
}) {
  const { t } = useTranslation('moderation');
  return (
    <ul ref={listRef} className="m-0 flex list-none flex-col gap-sm p-0">
      {reports.map((report) => (
        // Focusable from script only: the first row of a newly loaded page takes the focus.
        <li
          key={report.id}
          tabIndex={-1}
          className="rounded-lg bg-surface-container-low p-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <p className="m-0 flex flex-wrap items-center gap-xs text-label-sm text-on-surface-variant">
            <span className="font-semibold text-on-surface">{reasonLabel(t, report.reason)}</span>
            {report.createdAt ? <span>· {formatInstant(report.createdAt)}</span> : null}
            {report.reporterUserId ? (
              <span>
                · {t('reports.reporter')} <AccountRef userId={report.reporterUserId} />
              </span>
            ) : null}
          </p>
          {/* Also for a withheld report: moderation-service (#908) keeps back the reporter and the
              text, not the target, and without it nobody could follow the report up. */}
          {showTarget && report.targetType && report.targetId ? (
            <ReportTarget type={report.targetType} id={report.targetId} />
          ) : null}
          <p className="m-0 mt-xs whitespace-pre-wrap break-words text-body-md text-on-surface">
            {report.description ?? (
              <span className="text-on-surface-variant">
                {/* Both left out: moderation cannot yet tell who owns the reported spot (#908); an
                    erased reporter arrives as a stand-in id, never as null. */}
                {report.reporterUserId === null
                  ? t('reports.withheld')
                  : t('reports.noDescription')}
              </span>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}

/**
 * The reports behind a case. A refusal because the case is about the caller's own spot or account
 * is passed to `onOwnCase`, which closes the decision form and says why; it is not an error here.
 */
export function CaseReportsSection({
  caseId,
  onOwnCase,
}: {
  caseId: string;
  onOwnCase: (own: OwnCase) => void;
}) {
  const { moderationApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  const listRef = useRef<HTMLUListElement>(null);
  // Row to focus once a requested older page is shown (the button may be gone by then).
  const focusIndex = useRef<number | null>(null);

  const query = useInfiniteQuery({
    queryKey: moderationKeys.caseReports(caseId),
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => {
      try {
        return normalizeStaffReports(
          await moderationApi.getCaseReports(
            caseId,
            pageParam === 0 ? undefined : { page: pageParam, size: CASE_REPORTS_PAGE_SIZE },
            { signal },
          ),
        );
      } catch (error) {
        const own = ownCaseOf(error);
        if (own) onOwnCase(own);
        throw error;
      }
    },
    // No total count: a full page means there may be another one.
    getNextPageParam: (lastPage, pages) =>
      lastPage.length >= CASE_REPORTS_PAGE_SIZE ? pages.length : undefined,
    retry: false,
  });

  const reports = query.data?.pages.flat() ?? [];
  useEffect(() => {
    const index = focusIndex.current;
    if (index === null || index >= reports.length) return;
    focusIndex.current = null;
    focusRow(listRef, index);
  }, [reports.length]);

  if (query.isError && (isStaffReadUnavailable(query.error) || ownCaseOf(query.error))) return null;

  return (
    <section aria-labelledby={`case-reports-${caseId}`} className="flex flex-col gap-sm">
      <h3 id={`case-reports-${caseId}`} className="m-0 text-body-md font-semibold text-on-surface">
        {t('reports.caseTitle')}
      </h3>
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.isError && reports.length === 0 ? (
        <ReadError error={query.error} onRetry={() => void query.refetch()} />
      ) : reports.length === 0 ? (
        <p className="m-0 text-label-sm text-on-surface-variant">{t('reports.caseEmpty')}</p>
      ) : (
        <>
          <ReportList reports={reports} listRef={listRef} />
          {query.isFetchNextPageError ? (
            // Shown only after an "Older" click, whose button it replaces: focus its retry.
            <ReadError error={query.error} onRetry={() => void query.fetchNextPage()} focusRetry />
          ) : query.hasNextPage ? (
            // aria-disabled, not disabled: a focused button that becomes disabled drops focus.
            <Button
              variant="ghost"
              className="self-start aria-disabled:opacity-60"
              aria-disabled={query.isFetchingNextPage}
              onClick={() => {
                if (query.isFetchingNextPage) return;
                // The button may be gone (last page): keep the keyboard on the first new report.
                focusIndex.current = reports.length;
                void query.fetchNextPage();
              }}
            >
              {t('reports.older')}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}

/**
 * Reports that opened or fed no case. A server without this read (405 / route-less 404) leaves
 * the card out; any other failure is shown with a retry.
 */
export function ReportsWithoutCaseCard() {
  const { moderationApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  const [page, setPage] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  // Set by a paging click: once that page is shown, its first report takes the focus (the
  // clicked button may become disabled on the first or last page).
  const focusFirstRow = useRef(false);

  const query = useQuery({
    queryKey: moderationKeys.reportsWithoutCase(page),
    queryFn: async ({ signal }) =>
      normalizeStaffReports(
        await moderationApi.getReportsWithoutCase({ page, size: STAFF_REPORTS_PAGE_SIZE }, { signal }),
      ),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const busy = query.isFetching;
  const retryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focusFirstRow.current || busy || query.isPlaceholderData) return;
    focusFirstRow.current = false;
    // The page failed: the list and the paging buttons are gone, the retry is not.
    if (query.isError) retryRef.current?.focus();
    else focusRow(listRef, 0);
  }, [busy, query.isPlaceholderData, query.isError, query.data]);

  if (query.isError && isStaffReadUnavailable(query.error)) return null;

  return (
    <Card title={t('reports.withoutCaseTitle')}>
      <p className="m-0 mb-md text-label-sm text-on-surface-variant">
        {t('reports.withoutCaseDescription')}
      </p>
      {query.isError ? (
        <div className="mb-sm">
          <ReadError
            error={query.error}
            retryRef={retryRef}
            onRetry={() => {
              focusFirstRow.current = true;
              void query.refetch();
            }}
          />
        </div>
      ) : null}
      {query.data === undefined ? (
        query.isPending ? <LoadingState label={t('common:actions.loading')} /> : null
      ) : query.data.length === 0 ? (
        <p className="m-0 text-label-sm text-on-surface-variant">{t('reports.withoutCaseEmpty')}</p>
      ) : (
        <ReportList reports={query.data} listRef={listRef} showTarget />
      )}
      {query.data !== undefined && (page > 0 || query.data.length >= STAFF_REPORTS_PAGE_SIZE) ? (
        // aria-disabled while loading, not disabled: a focused button that becomes disabled
        // drops keyboard focus to the page.
        <div className="mt-md flex gap-xs">
          <Button
            variant="ghost"
            className="aria-disabled:opacity-60"
            disabled={page === 0}
            aria-disabled={busy}
            onClick={() => {
              if (busy) return;
              focusFirstRow.current = true;
              setPage((current) => Math.max(0, current - 1));
            }}
          >
            <Icon name="chevron_left" className="text-[1rem] leading-none" />
            {t('reports.newer')}
          </Button>
          <Button
            variant="ghost"
            className="aria-disabled:opacity-60"
            disabled={query.data.length < STAFF_REPORTS_PAGE_SIZE}
            aria-disabled={busy}
            onClick={() => {
              if (busy) return;
              focusFirstRow.current = true;
              setPage((current) => current + 1);
            }}
          >
            {t('reports.older')}
            <Icon name="chevron_right" className="text-[1rem] leading-none" />
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
