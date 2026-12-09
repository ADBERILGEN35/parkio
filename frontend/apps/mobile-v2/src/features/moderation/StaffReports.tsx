import { StyleSheet, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { isParkioApiError } from '@parkio/api-client';
import type { ModerationReport } from '@parkio/types';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Skeleton } from '@/components/ui/Skeleton';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { moderationKeys } from '@/data/keys';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { formatRelative } from '@/lib/time';
import { apiClient } from '@/services/api';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * A report as staff see it. moderation-service leaves out who wrote it and its text when the
 * reporter's account was erased or the spot's owner cannot be told.
 */
export type StaffReport = Omit<ModerationReport, 'reporterUserId'> & { reporterUserId: string | null };

/**
 * The staff report reads of moderation-service (`GET /moderation/cases/{caseId}/reports`,
 * `GET /moderation/reports?withoutCase=true`), newest first, at most 200. Requested here until
 * @parkio/api-client has them; the paths and answers are the same as the web's.
 */
export const staffReportsApi = {
  getCaseReports(caseId: string, signal?: AbortSignal): Promise<StaffReport[]> {
    return apiClient
      .get<StaffReport[]>(`/moderation/cases/${encodeURIComponent(caseId)}/reports`, { signal })
      .then((response) => response.data);
  },
  getReportsWithoutCase(signal?: AbortSignal): Promise<StaffReport[]> {
    return apiClient
      .get<StaffReport[]>('/moderation/reports', { params: { withoutCase: true }, signal })
      .then((response) => response.data);
  },
};

/** A server without these reads answers 404 with no code: nothing to show, not an error. */
function isMissingEndpoint(error: unknown): boolean {
  return isParkioApiError(error) && error.status === 404 && error.code !== 'CASE_NOT_FOUND';
}

function reasonLabel(reason: string, t: ReturnType<typeof useT>): string {
  const key = `report.${reason}` as TranslationKey;
  const label = t(key);
  return label === key ? reason : label;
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
      {showTarget ? (
        <View style={styles.chips}>
          <Chip label={t(`reports.target.${report.targetType}`)} size="sm" />
        </View>
      ) : null}
      <AppText variant="bodySm" color={colors.onSurfaceVariant}>
        {report.description?.trim() ? report.description : t('mod.reports.noDescription')}
      </AppText>
    </View>
  );
}

/** The reports behind a case, on the case screen. */
export function CaseReportsSection({ caseId }: { caseId: string }) {
  const theme = useTheme();
  const t = useT();
  const reports = useQuery({
    queryKey: moderationKeys.caseReports(caseId),
    queryFn: ({ signal }) => staffReportsApi.getCaseReports(caseId, signal),
    enabled: caseId.length > 0,
    retry: false,
  });
  if (reports.isError && isMissingEndpoint(reports.error)) return null;
  const state = queryScreenState(reports);
  const items = reports.data ?? [];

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
        items.map((report) => <StaffReportRow key={report.id} report={report} showTarget={false} />)
      )}
    </Card>
  );
}

/** Reports that opened or fed no case, in the staff queue. */
export function ReportsWithoutCaseList() {
  const theme = useTheme();
  const t = useT();
  const reports = useQuery({
    queryKey: moderationKeys.reportsWithoutCase(),
    queryFn: ({ signal }) => staffReportsApi.getReportsWithoutCase(signal),
    retry: false,
  });
  const missing = reports.isError && isMissingEndpoint(reports.error);
  const state = queryScreenState(reports);
  const items = reports.data ?? [];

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
        </Card>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 10 },
  list: { gap: 10, paddingHorizontal: 20, paddingTop: 8 },
  row: { gap: 4, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  rowHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chips: { flexDirection: 'row', gap: 6 },
  flex: { flex: 1 },
});
