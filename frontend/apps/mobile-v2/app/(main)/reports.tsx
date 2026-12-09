import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { CaseAboutMe } from '@parkio/types';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Sheet } from '@/components/ui/Sheet';
import { Skeleton } from '@/components/ui/Skeleton';
import { TextArea } from '@/components/ui/TextArea';
import { reportsKeys } from '@/data/keys';
import { casesAboutMeQueryOptions, myReportsQueryOptions } from '@/data/query-options/reports';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { formatRelative } from '@/lib/time';
import { MODERATION_NOTE_MAX_LENGTH } from '@/features/moderation/caseActions';
import { moderationApi } from '@/services/api';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

type Tab = 'sent' | 'penalties';

/**
 * "Bildirimlerim & itirazlar" (brief §12.7): sent reports + the decisions about the
 * user (#667). A decision notification opens this screen with `caseId`, which opens
 * the appeal for that case while it can still be appealed.
 */
export default function ReportsScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ caseId?: string }>();
  const requestedCaseId = typeof params.caseId === 'string' ? params.caseId : null;
  const [tab, setTab] = useState<Tab>(requestedCaseId ? 'penalties' : 'sent');
  // `null` until the user opens or closes an appeal; until then the notified case opens.
  const [picked, setPicked] = useState<{ caseId: string | null } | null>(null);
  // The draft and the case it was typed for: closing the sheet keeps it until it is sent.
  const [appealDraft, setAppealDraft] = useState<{ caseId: string | null; note: string }>({
    caseId: null,
    note: '',
  });
  const now = useNowTick(60_000);
  const { colors } = theme;

  const reports = useQuery(myReportsQueryOptions());
  const cases = useQuery(casesAboutMeQueryOptions());
  const reportsState = queryScreenState(reports);
  const casesState = queryScreenState(cases);

  const requestedAppealable = cases.data?.some(
    (item) => item.id === requestedCaseId && item.appealable,
  )
    ? requestedCaseId
    : null;
  const appealCaseId = picked ? picked.caseId : requestedAppealable;

  const appealNote = appealDraft.caseId === appealCaseId ? appealDraft.note : '';

  const closeAppeal = () => {
    setPicked({ caseId: null });
  };

  const appealMutation = useMutation({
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
    onError: (error) => {
      toast.show(describeApiError(error, t).message, 'error');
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
            <QueryFailureState
              state={reportsState}
              error={reports.error}
              title={t('reports.sent.loadError')}
              onRetry={() => void reports.refetch()}
            />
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
                  <Chip
                    icon={report.caseId ? 'briefcase-outline' : 'check'}
                    label={report.caseId ? t('reports.sent.caseOpened') : t('reports.sent.noCase')}
                    size="sm"
                  />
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
          <QueryFailureState
            state={casesState}
            error={cases.error}
            title={t('reports.decisions.error')}
            onRetry={() => void cases.refetch()}
          />
        ) : (cases.data ?? []).length === 0 ? (
          <EmptyState title={t('reports.penalties.empty')} />
        ) : (
          (cases.data ?? []).map((item) => (
            <DecisionCard
              key={item.id}
              item={item}
              now={now}
              onAppeal={() => setPicked({ caseId: item.id })}
            />
          ))
        )}
      </ScrollView>

      {/* Appeal sheet — opened from a decision, so its case is already filled in. */}
      <Sheet visible={appealCaseId !== null} onClose={closeAppeal} title={t('reports.appeal.title')}>
        <AppText variant="bodySm" color={colors.onSurfaceVariant}>
          {t('reports.appeal.body')}
        </AppText>
        <View style={styles.caseField}>
          <AppText variant="labelSm" color={colors.onSurfaceVariant}>
            {t('reports.appeal.caseId')}
          </AppText>
          <AppText variant="bodyMd" style={styles.mono} testID="appeal-case-id">
            {appealCaseId ?? ''}
          </AppText>
        </View>
        <TextArea
          label={t('spot.report.descriptionLabel')}
          placeholder={t('reports.appeal.placeholder')}
          value={appealNote}
          onChangeText={(note) => setAppealDraft({ caseId: appealCaseId, note })}
          maxLength={MODERATION_NOTE_MAX_LENGTH}
          minHeight={88}
        />
        <Button
          label={t('reports.appeal.submit')}
          loading={appealMutation.isPending}
          disabled={appealCaseId === null}
          onPress={() => {
            if (appealCaseId) appealMutation.mutate(appealCaseId);
          }}
        />
      </Sheet>
    </SafeAreaView>
  );
}

/** One decision about the user: an appeal button only while an appeal is possible. */
function DecisionCard({
  item,
  now,
  onAppeal,
}: {
  item: CaseAboutMe;
  now: number;
  onAppeal: () => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const { colors } = theme;

  return (
    <Card padding={14} style={styles.card}>
      <View style={styles.cardHeader}>
        <MaterialCommunityIcons name="gavel" size={18} color={colors.error} />
        <AppText variant="bodyMd" style={styles.cardTitle} numberOfLines={2}>
          {t(`reports.decision.${item.resolutionAction}`)}
        </AppText>
        <AppText variant="labelSm" color={colors.outline}>
          {formatRelative(item.resolvedAt, now, locale)}
        </AppText>
      </View>
      <View style={styles.cardFooter}>
        <Chip icon="flag-outline" label={t(`report.${item.reason}`)} size="sm" />
        <AppText variant="labelSm" color={colors.outline} numberOfLines={1} style={styles.mono}>
          {item.id}
        </AppText>
      </View>
      {item.appealable ? (
        <Button
          label={t('reports.appeal.cta')}
          variant="tonal"
          size="sm"
          block={false}
          onPress={onAppeal}
        />
      ) : item.appealStatus ? (
        <Chip icon="scale-balance" label={t(`reports.appeal.${item.appealStatus}`)} size="sm" />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  tabs: { paddingHorizontal: 20, paddingBottom: 10 },
  scroll: { padding: 20, paddingTop: 4, gap: 12 },
  loading: { gap: 12 },
  card: { gap: 8 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitle: { flex: 1, fontFamily: 'Inter_600SemiBold' },
  cardFooter: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  caseField: { gap: 2 },
  mono: { flex: 1 },
});
