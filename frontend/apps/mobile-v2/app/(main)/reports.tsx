import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isReportCaseClosed, type ModerationReport } from '@parkio/types';
import { QueryFailureState, useQueryScreen } from '@/components/feedback/QueryFailureState';
import { onePagePer } from '@/components/navigation/onePagePer';
import { AppText } from '@/components/ui/AppText';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Skeleton } from '@/components/ui/Skeleton';
import { reportsKeys } from '@/data/keys';
import { casesAboutMeQueryOptions, myReportsQueryOptions } from '@/data/query-options/reports';
import { useSessionMutation } from '@/data/useSessionMutation';
import { AppealSheet } from '@/features/moderation/appeal/AppealSheet';
import { describeAppealError, isFinalAppealError } from '@/features/moderation/appeal/appealErrors';
import { DecisionList } from '@/features/moderation/appeal/DecisionList';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import type { FriendlyApiError } from '@/lib/apiErrors';
import { formatRelative } from '@/lib/time';
import { moderationApi } from '@/services/api';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

type Tab = 'sent' | 'penalties';

export default onePagePer('caseId', ReportsScreen);

/**
 * "Bildirimlerim & itirazlar" (brief §12.7): sent reports + the decisions about the user (#667):
 * about the account and about the spots the user shared (D-A3). A decision notification opens this
 * screen with `caseId`, which opens the appeal for that case while it can still be appealed.
 */
function ReportsScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ caseId?: string }>();
  const requestedCaseId = typeof params.caseId === 'string' ? params.caseId : null;
  const [tab, setTab] = useState<Tab>(requestedCaseId ? 'penalties' : 'sent');
  // The appeal that is open: of the notified case, or of the one the user chose.
  const [picked, setPicked] = useState<{ caseId: string | null } | null>(null);
  // The draft and the case it was typed for: closing the sheet keeps it until it is sent.
  const [appealDraft, setAppealDraft] = useState<{ caseId: string | null; note: string }>({
    caseId: null,
    note: '',
  });
  // Why the last appeal of a case was refused; `final` when it cannot be appealed any more.
  const [failure, setFailure] = useState<{ caseId: string; error: FriendlyApiError; final: boolean } | null>(
    null,
  );
  const now = useNowTick(60_000);
  const { colors } = theme;

  const reports = useQuery(myReportsQueryOptions());
  const cases = useQuery(casesAboutMeQueryOptions());
  const { state: reportsState, failure: reportsFailure } = useQueryScreen(
    reports,
    tab === 'sent' ? tab : null,
  );
  const { state: casesState, failure: casesFailure } = useQueryScreen(
    cases,
    tab === 'penalties' ? tab : null,
  );

  const requestedAppealable = cases.data?.some(
    (item) => item.id === requestedCaseId && item.appealable,
  )
    ? requestedCaseId
    : null;
  // Held open like a form the user opened: the list can stop offering this appeal while it is written.
  const [openedRequest, setOpenedRequest] = useState<string | null>(null);
  if (requestedAppealable && openedRequest !== requestedAppealable) {
    setOpenedRequest(requestedAppealable);
    setPicked({ caseId: requestedAppealable });
  }
  const appealCaseId = picked?.caseId ?? null;

  const appealNote = appealDraft.caseId === appealCaseId ? appealDraft.note : '';
  const shownFailure = failure && failure.caseId === appealCaseId ? failure : null;

  const closeAppeal = () => {
    setFailure(null);
    setPicked({ caseId: null });
  };

  const appealMutation = useSessionMutation({
    mutationFn: (caseId: string) =>
      moderationApi.createAppeal({
        caseId,
        ...(appealNote.trim() ? { note: appealNote.trim() } : {}),
      }),
    onSuccess: () => {
      toast.show(t('reports.appeal.submitted'), 'success');
      setAppealDraft({ caseId: null, note: '' });
      closeAppeal();
      // Also refreshes the decisions, which now show the appeal instead of the button.
      void queryClient.invalidateQueries({ queryKey: reportsKeys.all });
    },
    onError: (error, caseId) => {
      const final = isFinalAppealError(error);
      setFailure({ caseId, error: describeAppealError(error, t), final });
      // The list offered an appeal it no longer has: read it again.
      if (final) void queryClient.invalidateQueries({ queryKey: reportsKeys.casesAboutMe() });
    },
  });

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader title={t('reports.title')} />
      <View style={styles.tabs}>
        <SegmentedControl
          options={[
            { value: 'sent', label: t('reports.tab.sent') },
            { value: 'penalties', label: t('reports.tab.penalties') },
          ]}
          value={tab}
          onChange={setTab}
        />
      </View>

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 32 }]}
        showsVerticalScrollIndicator={false}
      >
        {tab === 'sent' ? (
          reportsState === 'loading' ? (
            <View style={styles.loading}>
              <Skeleton height={84} radius={16} />
              <Skeleton height={84} radius={16} />
            </View>
          ) : reportsState !== 'ready' ? (
            <QueryFailureState {...reportsFailure} title={t('reports.sent.loadError')} />
          ) : (reports.data ?? []).length === 0 ? (
            <EmptyState title={t('reports.sent.empty')} />
          ) : (
            (reports.data ?? []).map((report) => (
              <Card key={report.id} padding={14} style={styles.card}>
                <View style={styles.cardHeader}>
                  <Chip
                    icon="flag-outline"
                    label={t(`report.${report.reason}`)}
                    size="sm"
                  />
                  <AppText variant="labelSm" color={colors.outline}>
                    {formatRelative(report.createdAt, now, locale)}
                  </AppText>
                </View>
                <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                  {t(`reports.target.${report.targetType}`)}
                  {report.description ? ` · ${report.description}` : ''}
                </AppText>
                <View style={styles.cardFooter}>
                  <Chip icon={caseChip(report).icon} label={t(caseChip(report).label)} size="sm" />
                  {report.caseId ? (
                    <AppText variant="labelSm" color={colors.outline} numberOfLines={1} style={styles.mono}>
                      {report.caseId}
                    </AppText>
                  ) : null}
                </View>
              </Card>
            ))
          )
        ) : casesState === 'loading' ? (
          <View style={styles.loading}>
            <Skeleton height={84} radius={16} />
          </View>
        ) : casesState !== 'ready' ? (
          <QueryFailureState {...casesFailure} title={t('reports.decisions.error')} />
        ) : (cases.data ?? []).length === 0 ? (
          <EmptyState title={t('reports.penalties.empty')} />
        ) : (
          <DecisionList
            cases={cases.data ?? []}
            now={now}
            onAppeal={(caseId) => {
              setFailure(null);
              setPicked({ caseId });
            }}
            onOpenSpot={(spotId) => router.push({ pathname: '/(main)/spots/[id]', params: { id: spotId } })}
          />
        )}
      </ScrollView>

      <AppealSheet
        caseId={appealCaseId}
        note={appealNote}
        onNoteChange={(note) => {
          setAppealDraft({ caseId: appealCaseId, note });
          if (shownFailure && !shownFailure.final) setFailure(null);
        }}
        onClose={closeAppeal}
        onSubmit={() => {
          if (appealCaseId && !appealMutation.isPending) {
            setFailure(null);
            // Held open by its case, not by the list: a refusal re-reads the list and stays said here.
            setPicked({ caseId: appealCaseId });
            appealMutation.mutate(appealCaseId);
          }
        }}
        submitting={appealMutation.isPending}
        error={shownFailure?.error ?? null}
        closed={shownFailure?.final ?? false}
      />
    </SafeAreaView>
  );
}

/**
 * What became of a sent report (C24): recorded without a case, or the case it opened, closed only
 * when the server says "CLOSED". An open case, a state this build does not know and an older
 * server's answer without the state read as opened. Nothing about the outcome.
 */
function caseChip(report: ModerationReport) {
  if (!report.caseId) return { icon: 'check', label: 'reports.sent.noCase' } as const;
  return isReportCaseClosed(report)
    ? ({ icon: 'briefcase-check-outline', label: 'reports.sent.caseClosed' } as const)
    : ({ icon: 'briefcase-outline', label: 'reports.sent.caseOpened' } as const);
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  tabs: { paddingHorizontal: 20, paddingBottom: 10 },
  scroll: { padding: 20, paddingTop: 4, gap: 12 },
  loading: { gap: 12 },
  card: { gap: 8 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardFooter: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mono: { flex: 1 },
});
