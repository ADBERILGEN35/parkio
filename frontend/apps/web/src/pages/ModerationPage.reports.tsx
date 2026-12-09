import { isParkioApiError } from '@parkio/api-client';
import { hasAdminRole, type ModerationReport } from '@parkio/types';
import { Button, Card, Icon, LoadingState } from '@parkio/ui';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import i18n from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { moderationKeys } from '@/data/keys';
import { formatInstant } from '@/lib/format';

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
 * Whether the server has no such read: moderation-service before the staff report endpoints
 * answers 404 with no domain code, or (seen on the local stack) a bare 500 INTERNAL_ERROR. The
 * section is then left out rather than shown as an error, since the case's report count still
 * shows; a domain answer such as 404 CASE_NOT_FOUND is shown.
 */
function isReportReadUnavailable(error: unknown): boolean {
  if (!isParkioApiError(error)) return false;
  if (error.status === 405 || error.status === 501) return true;
  if (error.status === 500 && error.code === 'INTERNAL_ERROR') return true;
  return error.status === 404 && ROUTE_MISSING_CODES.has(error.code ?? '');
}

/** Whose case a refusal of the reports read names: the caller's own spot or own account. */
export type OwnCase = 'spot' | 'account';

function ownCaseOf(error: unknown): OwnCase | null {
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

function reasonLabel(t: (key: string) => string, reason: string): string {
  const key = `reason.${reason}`;
  const translated = t(key);
  return translated !== key ? translated : i18n.t('common:unknownEnum');
}

function ReportList({ reports }: { reports: StaffReport[] }) {
  const { t } = useTranslation('moderation');
  return (
    <ul className="m-0 flex list-none flex-col gap-sm p-0">
      {reports.map((report) => (
        <li key={report.id} className="rounded-lg bg-surface-container-low p-sm">
          <p className="m-0 flex flex-wrap items-center gap-xs text-label-sm text-on-surface-variant">
            <span className="font-semibold text-on-surface">{reasonLabel(t, report.reason)}</span>
            {report.createdAt ? <span>· {formatInstant(report.createdAt)}</span> : null}
            {report.reporterUserId ? (
              <span>
                · {t('reports.reporter')} <AccountRef userId={report.reporterUserId} />
              </span>
            ) : null}
          </p>
          <p className="m-0 mt-xs whitespace-pre-wrap break-words text-body-md text-on-surface">
            {report.description ?? (
              <span className="text-on-surface-variant">
                {/* Both left out: moderation cannot yet tell who owns the reported spot (#908). */}
                {report.reporterUserId === null && report.caseId === null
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

  if (query.isError && (isReportReadUnavailable(query.error) || ownCaseOf(query.error))) return null;
  const reports = query.data?.pages.flat() ?? [];

  return (
    <section aria-labelledby={`case-reports-${caseId}`} className="flex flex-col gap-sm">
      <h3 id={`case-reports-${caseId}`} className="m-0 text-body-md font-semibold text-on-surface">
        {t('reports.caseTitle')}
      </h3>
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.isError && reports.length === 0 ? (
        <div className="flex flex-col items-start gap-xs">
          <FriendlyApiErrorMessage error={query.error} />
          {isParkioApiError(query.error) && query.error.code === 'PARKING_UNAVAILABLE' ? (
            <Button variant="ghost" onClick={() => void query.refetch()}>
              {t('common:actions.retry')}
            </Button>
          ) : null}
        </div>
      ) : reports.length === 0 ? (
        <p className="m-0 text-label-sm text-on-surface-variant">{t('reports.caseEmpty')}</p>
      ) : (
        <>
          <ReportList reports={reports} />
          {query.hasNextPage ? (
            <Button
              variant="ghost"
              className="self-start"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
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
 * Reports that opened no case (non-serious reasons). Shown only once the server has answered:
 * a server without this read leaves the card out.
 */
export function ReportsWithoutCaseCard() {
  const { moderationApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  const [page, setPage] = useState(0);

  const query = useQuery({
    queryKey: moderationKeys.reportsWithoutCase(page),
    queryFn: async ({ signal }) =>
      normalizeStaffReports(
        await moderationApi.getReportsWithoutCase({ page, size: STAFF_REPORTS_PAGE_SIZE }, { signal }),
      ),
    placeholderData: keepPreviousData,
    retry: false,
  });

  // Never answered: the server has no such read (or it failed before showing anything).
  if (query.data === undefined) return null;

  return (
    <Card title={t('reports.withoutCaseTitle')}>
      <p className="m-0 mb-md text-label-sm text-on-surface-variant">
        {t('reports.withoutCaseDescription')}
      </p>
      {query.isError && !isReportReadUnavailable(query.error) ? (
        <div className="mb-sm">
          <FriendlyApiErrorMessage error={query.error} />
        </div>
      ) : null}
      {query.data.length === 0 ? (
        <p className="m-0 text-label-sm text-on-surface-variant">{t('reports.withoutCaseEmpty')}</p>
      ) : (
        <ReportList reports={query.data} />
      )}
      {page > 0 || query.data.length >= STAFF_REPORTS_PAGE_SIZE ? (
        <div className="mt-md flex gap-xs">
          <Button
            variant="ghost"
            disabled={page === 0 || query.isFetching}
            onClick={() => setPage((current) => Math.max(0, current - 1))}
          >
            <Icon name="chevron_left" className="text-[16px] leading-none" />
            {t('reports.newer')}
          </Button>
          <Button
            variant="ghost"
            disabled={query.data.length < STAFF_REPORTS_PAGE_SIZE || query.isFetching}
            onClick={() => setPage((current) => current + 1)}
          >
            {t('reports.older')}
            <Icon name="chevron_right" className="text-[16px] leading-none" />
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
