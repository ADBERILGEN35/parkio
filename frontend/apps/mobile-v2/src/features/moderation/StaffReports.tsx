import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useInfiniteQuery } from '@tanstack/react-query';
import { isParkioApiError } from '@parkio/api-client';
import { isModerationCaseReason, type ModerationReport } from '@parkio/types';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { PressableScale } from '@/components/ui/PressableScale';
import { Skeleton } from '@/components/ui/Skeleton';
import { SpokenText } from '@/components/ui/Spoken';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { moderationKeys } from '@/data/keys';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { formatRelative } from '@/lib/time';
import { moderationApi } from '@/services/api';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * A report as staff see it. moderation-service sends null for who wrote it and its text when the
 * reporter's account was erased or the spot's owner cannot be told.
 */
export type StaffReport = Omit<ModerationReport, 'reporterUserId'> & { reporterUserId: string | null };

/** Reports per page, as the web asks; a full page means there may be more. */
export const STAFF_REPORTS_PAGE_SIZE = 50;

/**
 * The staff report reads (`GET /moderation/cases/{caseId}/reports`,
 * `GET /moderation/reports?withoutCase=true`), newest first, paged from 0, as the web asks.
 * The api-client types `reporterUserId` as always set; staff reads send it as null when withheld.
 */
const staffReportsApi = {
  getCaseReports(caseId: string, page: number, signal?: AbortSignal): Promise<StaffReport[]> {
    return moderationApi.getCaseReports(
      caseId,
      { page, size: STAFF_REPORTS_PAGE_SIZE },
      { signal },
    ) as Promise<StaffReport[]>;
  },
  getReportsWithoutCase(page: number, signal?: AbortSignal): Promise<StaffReport[]> {
    return moderationApi.getReportsWithoutCase(
      { page, size: STAFF_REPORTS_PAGE_SIZE },
      { signal },
    ) as Promise<StaffReport[]>;
  },
};

/** Codes of a 404 that names no domain reason: the route itself is missing. */
const ROUTE_MISSING_CODES = new Set(['', 'NOT_FOUND', 'UNKNOWN_ERROR']);

/**
 * Whether the read itself is missing, as the web decides: moderation-service before #908 answers
 * the case read 404 with no domain code, and `GET /moderation/reports` 405 (it maps that path for
 * POST only). Every other failure, an outage too, is shown with a retry.
 */
function isMissingEndpoint(error: unknown): boolean {
  if (!isParkioApiError(error)) return false;
  if (error.status === 405) return true;
  return error.status === 404 && ROUTE_MISSING_CODES.has(error.code ?? '');
}

/**
 * The pages as one list. Paging is by offset, newest first: a report that arrives between two pages
 * pushes the last row of one page to the start of the next, so a repeated id keeps its first row.
 */
export function uniqueReports(pages: StaffReport[][] | undefined): StaffReport[] {
  const seen = new Set<string>();
  const items: StaffReport[] = [];
  for (const report of pages?.flat() ?? []) {
    if (seen.has(report.id)) continue;
    seen.add(report.id);
    items.push(report);
  }
  return items;
}

/** The next page while the last one came back full. */
function nextPage(lastPage: StaffReport[], pages: StaffReport[][]): number | undefined {
  return lastPage.length >= STAFF_REPORTS_PAGE_SIZE ? pages.length : undefined;
}

/** Staff see a reason this build does not know as the server names it. */
function reasonLabel(reason: string, t: ReturnType<typeof useT>): string {
  return isModerationCaseReason(reason) ? t(`report.${reason}`) : reason;
}

/**
 * What a report without a case is about (RVP-1): the spot as a link, anything else by its id. Shown
 * also when the reporter is withheld: moderation-service keeps back who reported, not the target.
 */
function ReportTarget({ report }: { report: StaffReport }) {
  const theme = useTheme();
  const t = useT();
  const router = useRouter();
  return (
    <View style={styles.target}>
      <Chip label={t(`reports.target.${report.targetType}`)} size="sm" />
      {report.targetType === 'PARKING_SPOT' ? (
        <PressableScale
          scaleTo={0.98}
          onPress={() => router.push({ pathname: '/(main)/spots/[id]', params: { id: report.targetId } })}
          // Drawn 32 dp high.
          hitSlop={6}
          accessibilityRole="link"
          accessibilityLabel={t('reports.viewSpot')}
          style={styles.spotLink}
        >
          <AppText variant="labelMd" color={theme.colors.primaryInk}>
            {t('reports.viewSpot')}
          </AppText>
        </PressableScale>
      ) : (
        <AppText variant="labelSm" color={theme.colors.outline} selectable style={styles.flex}>
          {report.targetId}
        </AppText>
      )}
    </View>
  );
}

function StaffReportRow({ report, showTarget }: { report: StaffReport; showTarget: boolean }) {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const now = useNowTick(60_000);
  const { colors } = theme;
  return (
    <View style={[styles.row, { borderColor: colors.outlineVariant }]} testID={`staff-report-${report.id}`}>
      <View style={styles.rowHeader}>
        <AppText variant="bodyMd" style={styles.flex}>
          {reasonLabel(report.reason, t)}
        </AppText>
        <AppText variant="labelSm" color={colors.onSurfaceVariant}>
          {formatRelative(report.createdAt, now, locale)}
        </AppText>
      </View>
      {showTarget ? <ReportTarget report={report} /> : null}
      <AppText variant="bodySm" color={colors.onSurfaceVariant}>
        {report.description?.trim()
          ? report.description
          : // moderation sends null for both who wrote it and its text while the spot's owner is unknown.
            report.reporterUserId === null
            ? t('mod.reports.withheld')
            : t('mod.reports.noDescription')}
      </AppText>
    </View>
  );
}

/** The reports behind a case, on the case screen. */
export function CaseReportsSection({ caseId }: { caseId: string }) {
  const theme = useTheme();
  const t = useT();
  const reports = useInfiniteQuery({
    queryKey: moderationKeys.caseReports(caseId),
    queryFn: ({ pageParam, signal }) => staffReportsApi.getCaseReports(caseId, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: nextPage,
    enabled: caseId.length > 0,
    retry: false,
  });
  if (reports.isError && !reports.data && isMissingEndpoint(reports.error)) return null;
  const state = queryScreenState(reports);
  const items = uniqueReports(reports.data?.pages);

  return (
    <Card style={styles.card}>
      <AppText variant="labelMd" uppercase color={theme.colors.onSurfaceVariant}>
        {t('mod.reports.caseTitle')}
      </AppText>
      {state === 'loading' ? (
        <Skeleton height={56} radius={12} />
      ) : state !== 'ready' ? (
        <QueryFailureState
          state={state}
          error={reports.error}
          title={t('mod.reports.loadError')}
          onRetry={() => void reports.refetch()}
        />
      ) : items.length === 0 ? (
        <AppText variant="bodySm" color={theme.colors.onSurfaceVariant}>
          {t('mod.reports.caseEmpty')}
        </AppText>
      ) : (
        <>
          {items.map((report) => (
            <StaffReportRow key={report.id} report={report} showTarget={false} />
          ))}
          <LoadMore reports={reports} />
        </>
      )}
    </Card>
  );
}

/** Reports that opened or fed no case, in the staff queue. */
export function ReportsWithoutCaseList() {
  const theme = useTheme();
  const t = useT();
  const reports = useInfiniteQuery({
    queryKey: moderationKeys.reportsWithoutCase(),
    queryFn: ({ pageParam, signal }) => staffReportsApi.getReportsWithoutCase(pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: nextPage,
    retry: false,
  });
  const missing = reports.isError && !reports.data && isMissingEndpoint(reports.error);
  const state = queryScreenState(reports);
  const items = uniqueReports(reports.data?.pages);

  return (
    <View style={styles.list}>
      <AppText variant="bodySm" color={theme.colors.onSurfaceVariant}>
        {t('mod.reports.withoutCaseDescription')}
      </AppText>
      {missing ? (
        <AppText variant="bodySm" color={theme.colors.onSurfaceVariant}>
          {t('mod.reports.unavailable')}
        </AppText>
      ) : state === 'loading' ? (
        <Skeleton height={72} radius={14} />
      ) : state !== 'ready' ? (
        <QueryFailureState
          state={state}
          error={reports.error}
          title={t('mod.reports.loadError')}
          onRetry={() => void reports.refetch()}
        />
      ) : items.length === 0 ? (
        <AppText variant="bodySm" color={theme.colors.onSurfaceVariant}>
          {t('mod.reports.withoutCaseEmpty')}
        </AppText>
      ) : (
        <Card style={styles.card}>
          {items.map((report) => (
            <StaffReportRow key={report.id} report={report} showTarget />
          ))}
          <LoadMore reports={reports} />
        </Card>
      )}
    </View>
  );
}

/** "Load more" while the last page came back full; a failed page says so and can be asked again. */
function LoadMore({
  reports,
}: {
  reports: { hasNextPage: boolean; isFetchingNextPage: boolean; isFetchNextPageError: boolean; fetchNextPage: () => unknown };
}) {
  const theme = useTheme();
  const t = useT();
  if (!reports.hasNextPage) return null;
  return (
    <View style={styles.more}>
      {reports.isFetchNextPageError ? (
        <SpokenText variant="bodySm" color={theme.colors.error} accessibilityRole="alert">
          {t('mod.reports.loadError')}
        </SpokenText>
      ) : null}
      <Button
        label={t('mod.reports.loadMore')}
        variant="tonal"
        size="sm"
        loading={reports.isFetchingNextPage}
        onPress={() => void reports.fetchNextPage()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  more: { gap: 6, paddingTop: 8 },
  card: { gap: 10 },
  list: { gap: 10, paddingHorizontal: 20, paddingTop: 8 },
  row: { gap: 4, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  rowHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  target: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  spotLink: { paddingVertical: 8 },
  flex: { flex: 1 },
});
