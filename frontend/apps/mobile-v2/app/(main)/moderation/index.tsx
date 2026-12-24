import { useRef, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { isParkioApiError } from '@parkio/api-client';
import {
  hasAdminRole,
  hasPrivilegedRole,
  type ModerationAppeal,
  type ModerationCase,
  type ModerationSeverity,
  type ModerationStatus,
} from '@parkio/types';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { EmptyState } from '@/components/ui/EmptyState';
import { PressableScale } from '@/components/ui/PressableScale';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Skeleton } from '@/components/ui/Skeleton';
import { moderationKeys } from '@/data/keys';
import { useSessionMutation } from '@/data/useSessionMutation';
import { describeResolutionError } from '@/features/moderation/moderationError';
import { ReportsWithoutCaseList } from '@/features/moderation/StaffReports';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { formatRelative } from '@/lib/time';
import { moderationApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

const SEVERITY_COLOR: Record<ModerationSeverity, string> = {
  LOW: '#727687',
  MEDIUM: '#A06500',
  HIGH: '#BA1A1A',
  CRITICAL: '#7F1D1D',
};

type Section = 'cases' | 'appeals' | 'reports';

/** Staff moderation queue (brief §12.10) — MODERATOR/ADMIN only. */
export default function ModerationQueueScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const insets = useSafeAreaInsets();
  const [section, setSection] = useState<Section>('cases');
  const [status, setStatus] = useState<ModerationStatus>('OPEN');
  // The spinner is for the user's own pull only, not for the minute poll.
  const [pulling, setPulling] = useState(false);
  // Either answer to an appeal is final, so the admin confirms it (MB-23).
  const [deciding, setDeciding] = useState<{ appealId: string; accepted: boolean } | null>(null);
  // Two presses can land in one frame: the second would be refused and look like a failure.
  const sending = useRef(false);
  const now = useNowTick(60_000);
  const { colors } = theme;

  const staff = hasPrivilegedRole(user?.roles ?? []);
  const admin = hasAdminRole(user?.roles ?? []);

  const cases = useQuery({
    queryKey: moderationKeys.cases(status),
    queryFn: () => moderationApi.getModerationCases(status),
    enabled: staff,
    // Closed statuses only grow and nobody acts on them: no need to download them every minute.
    refetchInterval: status === 'OPEN' || status === 'IN_REVIEW' ? 60_000 : false,
  });
  const appeals = useQuery({
    queryKey: moderationKeys.appeals(),
    queryFn: () => moderationApi.getModerationAppeals(),
    enabled: staff && section === 'appeals',
  });

  const resolveAppeal = useSessionMutation({
    mutationFn: (input: { appealId: string; accepted: boolean }) =>
      moderationApi.resolveModerationAppeal(input.appealId, { accepted: input.accepted }),
    onSuccess: () => {
      toast.show(t('mod.appeals.resolved'), 'success');
      void queryClient.invalidateQueries({ queryKey: moderationKeys.appeals() });
    },
    // Appeal resolution is ADMIN-only in moderation-service.
    onError: (error) => {
      toast.show(describeResolutionError(error, t, true), 'error');
      // A refused appeal was usually decided meanwhile: show the list as it is now.
      if (isParkioApiError(error) && error.status >= 400 && error.status < 500) {
        void queryClient.invalidateQueries({ queryKey: moderationKeys.appeals() });
      }
    },
    onSettled: () => {
      sending.current = false;
      setDeciding(null);
    },
  });

  const decide = () => {
    if (!deciding || sending.current) return;
    sending.current = true;
    resolveAppeal.mutate(deciding);
  };

  if (!staff) {
    return <Redirect href="/(main)/(tabs)/map" />;
  }

  const casesState = queryScreenState(cases);
  const appealsState = queryScreenState(appeals);
  const statusFilters: ModerationStatus[] = ['OPEN', 'IN_REVIEW', 'RESOLVED', 'REJECTED', 'EXPIRED'];
  const openAppeals = (appeals.data ?? []).filter((appeal) => appeal.status === 'OPEN');

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader title={t('mod.title')} />
      <View style={styles.sectionTabs}>
        <SegmentedControl
          options={[
            { value: 'cases', label: t('mod.case.title') },
            { value: 'appeals', label: t('mod.appeals.title') },
            { value: 'reports', label: t('mod.reports.tab') },
          ]}
          value={section}
          onChange={setSection}
        />
      </View>

      {section === 'cases' ? (
        <>
          <View style={styles.filters}>
            {statusFilters.map((candidate) => (
              <Chip
                key={candidate}
                label={t(`mod.filter.${candidate}`)}
                size="sm"
                selected={status === candidate}
                onPress={() => setStatus(candidate)}
              />
            ))}
          </View>
          {casesState === 'loading' ? (
            <View style={styles.loading}>
              <Skeleton height={84} radius={16} />
              <Skeleton height={84} radius={16} />
            </View>
          ) : casesState !== 'ready' ? (
            <QueryFailureState
              state={casesState}
              error={cases.error}
              title={t('mod.loadError')}
              onRetry={() => void cases.refetch()}
            />
          ) : (cases.data ?? []).length === 0 ? (
            <EmptyState title={t('mod.empty')} />
          ) : (
            <FlatList
              data={cases.data}
              keyExtractor={(item) => item.id}
              contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 28 }]}
              refreshing={pulling}
              onRefresh={() => {
                setPulling(true);
                void cases.refetch().finally(() => setPulling(false));
              }}
              renderItem={({ item }) => (
                <CaseRow
                  moderationCase={item}
                  locale={locale}
                  now={now}
                  onPress={() =>
                    router.push({ pathname: '/(main)/moderation/[id]', params: { id: item.id } })
                  }
                />
              )}
            />
          )}
        </>
      ) : section === 'reports' ? (
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 28 }}>
          <ReportsWithoutCaseList />
        </ScrollView>
      ) : appealsState === 'loading' ? (
        <View style={styles.loading}>
          <Skeleton height={84} radius={16} />
        </View>
      ) : appealsState !== 'ready' ? (
        <QueryFailureState
          state={appealsState}
          error={appeals.error}
          title={t('mod.appeals.loadError')}
          onRetry={() => void appeals.refetch()}
        />
      ) : openAppeals.length === 0 ? (
        <EmptyState title={t('mod.appeals.empty')} />
      ) : (
        <FlatList
          data={openAppeals}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 28 }]}
          renderItem={({ item }) => (
            <AppealRow
              appeal={item}
              locale={locale}
              now={now}
              admin={admin}
              busy={resolveAppeal.isPending}
              onResolve={(accepted) => setDeciding({ appealId: item.id, accepted })}
            />
          )}
        />
      )}
      <ConfirmModal
        visible={deciding !== null}
        title={t(deciding?.accepted ? 'mod.appeals.confirmAcceptTitle' : 'mod.appeals.confirmRejectTitle')}
        body={t(deciding?.accepted ? 'mod.appeals.givesBack' : 'mod.appeals.rejectKeeps')}
        confirmLabel={t(deciding?.accepted ? 'mod.appeals.confirmAccept' : 'mod.appeals.confirmReject')}
        cancelLabel={t('common.cancel')}
        loading={resolveAppeal.isPending}
        onConfirm={decide}
        onCancel={() => setDeciding(null)}
      />
    </SafeAreaView>
  );
}

function CaseRow({
  moderationCase,
  locale,
  now,
  onPress,
}: {
  moderationCase: ModerationCase;
  locale: 'tr' | 'en';
  now: number;
  onPress: () => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const reason = t(`report.${moderationCase.reason}`);
  const severity = t(`mod.severity.${moderationCase.severity}`);
  const target = t(`reports.target.${moderationCase.targetType}`);
  const reports = t('mod.case.reports', { count: moderationCase.reportCount });
  const age = formatRelative(moderationCase.openedAt, now, locale);
  return (
    <PressableScale
      scaleTo={0.98}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[
        reason,
        severity,
        target,
        reports,
        age,
        moderationCase.assignedModeratorId ? t('mod.case.assigned') : '',
      ]
        .filter((part) => part.length > 0)
        .join(', ')}
    >
      <Card padding={14} style={styles.caseCard}>
        <View style={styles.caseHeader}>
          <View
            style={[
              styles.severityDot,
              // A severity this build does not know gets the quiet colour.
              { backgroundColor: SEVERITY_COLOR[moderationCase.severity] ?? SEVERITY_COLOR.LOW },
            ]}
          />
          <AppText variant="bodyMd" style={styles.caseReason} numberOfLines={1}>
            {reason}
          </AppText>
          <AppText variant="labelSm" color={colors.outline}>
            {age}
          </AppText>
        </View>
        <View style={styles.caseMeta}>
          <Chip label={target} size="sm" />
          <Chip label={severity} size="sm" />
          <Chip icon="flag-outline" label={reports} size="sm" />
          {moderationCase.assignedModeratorId ? (
            <MaterialCommunityIcons name="account-check-outline" size={16} color={colors.secondary} />
          ) : null}
        </View>
      </Card>
    </PressableScale>
  );
}

function AppealRow({
  appeal,
  locale,
  now,
  admin,
  busy,
  onResolve,
}: {
  appeal: ModerationAppeal;
  locale: 'tr' | 'en';
  now: number;
  admin: boolean;
  busy: boolean;
  onResolve: (accepted: boolean) => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  return (
    <Card padding={14} style={styles.caseCard}>
      <View style={styles.caseHeader}>
        <MaterialCommunityIcons name="gavel" size={17} color={colors.tertiary} />
        <AppText variant="labelSm" color={colors.outline} style={styles.caseReason} numberOfLines={1}>
          {appeal.caseId}
        </AppText>
        <AppText variant="labelSm" color={colors.outline}>
          {formatRelative(appeal.createdAt, now, locale)}
        </AppText>
      </View>
      {appeal.note ? (
        <AppText variant="bodySm" color={colors.onSurfaceVariant}>
          {appeal.note}
        </AppText>
      ) : null}
      {admin ? (
        <View style={styles.appealActions}>
          <Button
            label={t('mod.appeals.accept')}
            size="sm"
            block={false}
            disabled={busy}
            onPress={() => onResolve(true)}
          />
          <Button
            label={t('mod.appeals.reject')}
            variant="ghost"
            size="sm"
            block={false}
            disabled={busy}
            onPress={() => onResolve(false)}
          />
        </View>
      ) : (
        <AppText variant="labelSm" color={colors.outline}>
          {t('mod.action.adminOnly')}
        </AppText>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  sectionTabs: { paddingHorizontal: 20, paddingBottom: 8 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 20, paddingBottom: 8 },
  loading: { padding: 20, gap: 12 },
  list: { padding: 20, paddingTop: 4, gap: 10 },
  caseCard: { gap: 8 },
  caseHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  severityDot: { width: 10, height: 10, borderRadius: 5 },
  caseReason: { flex: 1, fontFamily: 'Inter_600SemiBold' },
  caseMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  appealActions: { flexDirection: 'row', gap: 8 },
});
