import { useState } from 'react';
import { Image, ScrollView, StyleSheet, View } from 'react-native';
import { Redirect, useLocalSearchParams } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { isParkioApiError } from '@parkio/api-client';
import {
  ADMIN_MODERATION_ACTIONS,
  hasPrivilegedRole,
  isClosedModerationStatus,
  isPendingModeration,
  type ModerationAction,
} from '@parkio/types';
import { QueryFailureState, useQueryScreen } from '@/components/feedback/QueryFailureState';
import { onePagePer } from '@/components/navigation/onePagePer';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { KeyboardSpace } from '@/components/ui/KeyboardSpace';
import { OptionSheet } from '@/components/ui/OptionSheet';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { TextArea } from '@/components/ui/TextArea';
import { spotTitle } from '@/components/spots/spotChips';
import { spotStatusLabel } from '@/components/spots/spotStatusLabel';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { moderationKeys } from '@/data/keys';
import { spotDetailQueryOptions } from '@/data/query-options/parking';
import { useSessionMutation } from '@/data/useSessionMutation';
import { MODERATION_NOTE_MAX_LENGTH, caseActionsFor } from '@/features/moderation/caseActions';
import { describeResolutionError } from '@/features/moderation/moderationError';
import { CaseReportsSection } from '@/features/moderation/StaffReports';
import { useSpotPhoto } from '@/features/spots/useSpotPhoto';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { formatDateTime, formatRelative } from '@/lib/time';
import { moderationApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

const ACTION_ICONS: Record<ModerationAction, React.ComponentProps<typeof MaterialCommunityIcons>['name']> = {
  APPROVE: 'check-circle-outline',
  REJECT: 'close-circle-outline',
  MARK_FILLED: 'car-off',
  MARK_RISKY: 'alert-octagon-outline',
  REDUCE_TRUST: 'shield-off-outline',
  DEDUCT_POINTS: 'minus-circle-outline',
  SUSPEND_USER: 'account-lock-outline',
  RESTORE_USER: 'account-check-outline',
};

/** How a spot ended, as parking-service reports it (D-B6); another value reads as a plain ended spot. */
const SPOT_END_REASONS = [
  'EXPIRED',
  'FILLED',
  'CLAIMED',
  'OWNER_SUSPENDED',
  'OWNER_ERASED',
  'WITHDRAWN_BY_OWNER',
] as const;
type SpotEndReason = (typeof SPOT_END_REASONS)[number];

function isSpotEndReason(value: string | null | undefined): value is SpotEndReason {
  return (SPOT_END_REASONS as readonly (string | null | undefined)[]).includes(value);
}

/** High enough for an upright photo, the usual one from a phone. */
const EVIDENCE_HEIGHT = 360;

export default onePagePer('id', ModerationCaseScreen);

/** Case detail: evidence, snapshot, role-gated resolution (brief §12.10). */
function ModerationCaseScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ id: string }>();
  const caseId = typeof params.id === 'string' ? params.id : '';
  const user = useAuthStore((s) => s.user);
  const insets = useSafeAreaInsets();
  const [actionSheet, setActionSheet] = useState(false);
  const [pendingAction, setPendingAction] = useState<ModerationAction | null>(null);
  // The action chosen in the sheet, confirmed once the sheet has gone (MPROF-21).
  const [chosenAction, setChosenAction] = useState<ModerationAction | null>(null);
  const [note, setNote] = useState('');
  const [imageFailed, setImageFailed] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const now = useNowTick(60_000);
  const { colors } = theme;

  const staff = hasPrivilegedRole(user?.roles ?? []);

  const caseQuery = useQuery({
    queryKey: moderationKeys.caseDetail(caseId),
    queryFn: () => moderationApi.getModerationCase(caseId),
    enabled: staff && caseId.length > 0,
  });
  const moderationCase = caseQuery.data ?? null;
  const { state: caseState, failure: caseFailure } = useQueryScreen(caseQuery, caseId);

  const isSpotTarget = moderationCase?.targetType === 'PARKING_SPOT';
  const spotQuery = useQuery({
    ...spotDetailQueryOptions(moderationCase?.targetId ?? ''),
    enabled: Boolean(isSpotTarget && moderationCase?.targetId),
    retry: false,
  });
  const photo = useSpotPhoto(isSpotTarget && spotQuery.data ? moderationCase!.targetId : null);

  const assign = useSessionMutation({
    mutationFn: () => moderationApi.assignModerationCase(caseId),
    onSuccess: (updated) => {
      queryClient.setQueryData(moderationKeys.caseDetail(caseId), updated);
      void queryClient.invalidateQueries({ queryKey: [...moderationKeys.all, 'cases'] });
    },
    onError: (error) => {
      toast.show(describeApiError(error, t).message, 'error');
      // 409: the case changed meanwhile; CASE_ASSIGNED: another moderator took it first (D-B7). Show
      // the case as it is now, without the assign button.
      if (isParkioApiError(error) && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: moderationKeys.caseDetail(caseId) });
        void queryClient.invalidateQueries({ queryKey: [...moderationKeys.all, 'cases'] });
      }
    },
  });

  const resolve = useSessionMutation({
    mutationFn: (action: ModerationAction) =>
      moderationApi.resolveModerationCase(caseId, {
        action,
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    onSuccess: (updated) => {
      toast.show(t('mod.case.resolved'), 'success');
      queryClient.setQueryData(moderationKeys.caseDetail(caseId), updated);
      void queryClient.invalidateQueries({ queryKey: [...moderationKeys.all, 'cases'] });
      setPendingAction(null);
    },
    onError: (error, action) => {
      setPendingAction(null);
      toast.show(describeResolutionError(error, t, ADMIN_MODERATION_ACTIONS.includes(action)), 'error');
      // A refusal usually means the case changed meanwhile (decided by someone else, or its
      // spot's review ended, #814): show it as it is now.
      if (isParkioApiError(error) && error.status >= 400 && error.status < 500) {
        void queryClient.invalidateQueries({ queryKey: moderationKeys.caseDetail(caseId) });
      }
    },
  });

  if (!staff) {
    return <Redirect href="/(main)/(tabs)/map" />;
  }

  const terminal = moderationCase ? isClosedModerationStatus(moderationCase.status) : false;
  // Only the actions moderation-service accepts from this caller on this case: no MARK_FILLED,
  // the account-level ones for admins only (#678), and each only on the target it acts on.
  const availableActions = moderationCase ? caseActionsFor(user?.roles ?? [], moderationCase.targetType) : [];
  // A 404 means parking-service will not hand out this photo: a retry cannot change that.
  const photoGone = isParkioApiError(photo.error) && photo.error.status === 404;
  // APPROVE on a spot waiting for review publishes it, so nobody publishes a photo they have not seen.
  const approvePublishes = Boolean(isSpotTarget && spotQuery.data && isPendingModeration(spotQuery.data.status));
  // Not loaded yet, or a request that failed: it may be one. A spot that is gone publishes nothing.
  const spotGone = isParkioApiError(spotQuery.error) && spotQuery.error.status === 404;
  const spotUnseen = isSpotTarget && !spotQuery.data && !spotGone;
  const approveNeedsPhoto = (approvePublishes || spotUnseen) && !(photo.data && imageLoaded && !imageFailed);
  // D-B6 (MOD-14): the spot of an open case ended while published; the case stays decidable.
  const spotEndedAt = moderationCase && !terminal ? (moderationCase.spotEndedAt ?? null) : null;
  const spotEndReason = isSpotEndReason(moderationCase?.spotEndReason)
    ? t(`mod.spotEndReason.${moderationCase.spotEndReason}`)
    : null;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader title={t('mod.case.title')} />
      {caseState === 'offline' || caseState === 'error' ? (
        <QueryFailureState {...caseFailure} title={t('mod.case.loadError')} />
      ) : caseState === 'loading' || !moderationCase ? (
        <View style={styles.loading}>
          <Skeleton height={100} radius={16} />
          <Skeleton height={180} radius={16} />
        </View>
      ) : (
        <KeyboardSpace>
          <ScrollView
            contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 32 }]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
          >
            {/* Case facts */}
            <Card style={styles.card}>
              <View style={styles.headerRow}>
                <AppText variant="titleMd" style={styles.reason}>
                  {t(`report.${moderationCase.reason}`)}
                </AppText>
                <Chip label={t(`mod.filter.${moderationCase.status}`)} size="sm" />
              </View>
              <View style={styles.metaRow}>
                <Chip label={t(`reports.target.${moderationCase.targetType}`)} size="sm" />
                <Chip label={t(`mod.severity.${moderationCase.severity}`)} size="sm" />
                <Chip icon="flag-outline" label={t('mod.case.reports', { count: moderationCase.reportCount })} size="sm" />
                {spotEndedAt ? <Chip icon="timer-off-outline" label={t('mod.case.spotEnded')} size="sm" /> : null}
              </View>
              {spotEndedAt ? (
                <View style={styles.spotEnded}>
                  <AppText variant="bodySm">
                    {spotEndReason
                      ? t('mod.case.spotEndedAt', { when: formatDateTime(spotEndedAt, locale), reason: spotEndReason })
                      : t('mod.case.spotEndedAtNoReason', { when: formatDateTime(spotEndedAt, locale) })}
                  </AppText>
                  <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                    {t('mod.case.spotEndedDecision')}
                  </AppText>
                </View>
              ) : null}
              <AppText variant="labelSm" color={colors.outline}>
                {formatRelative(moderationCase.openedAt, now, locale)} ·{' '}
                {moderationCase.assignedModeratorId ? t('mod.case.assigned') : t('mod.case.unassigned')}
              </AppText>
              {!terminal && !moderationCase.assignedModeratorId && (
                <Button
                  label={t('mod.case.assign')}
                  variant="tonal"
                  size="md"
                  onPress={() => assign.mutate()}
                  loading={assign.isPending}
                />
              )}
            </Card>

            {/* Evidence */}
            {isSpotTarget && (
              <Card style={styles.card}>
                <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
                  {t('mod.case.evidence')}
                </AppText>
                {spotQuery.data ? (
                  <>
                    <View
                      style={[styles.photoWrap, { backgroundColor: colors.surfaceContainer2 }]}
                      testID="case-evidence-frame"
                    >
                      {photo.data && !imageFailed ? (
                        <Image
                          source={{ uri: photo.data }}
                          style={styles.photo}
                          // The whole photo: the decision is about all of it (MB-23).
                          resizeMode="contain"
                          testID="case-evidence-photo"
                          onLoad={() => setImageLoaded(true)}
                          onError={() => setImageFailed(true)}
                        />
                      ) : photo.isError || imageFailed ? (
                        <View style={styles.photoError}>
                          <MaterialCommunityIcons name="image-off-outline" size={28} color={colors.onSurfaceVariant} />
                          <AppText variant="bodySm" color={colors.onSurfaceVariant} align="center">
                            {photoGone && !imageFailed ? t('mod.case.photoUnavailable') : t('mod.case.photoError')}
                          </AppText>
                          {photoGone && !imageFailed ? null : (
                            <Button
                              label={t('common.retry')}
                              variant="tonal"
                              size="sm"
                              loading={photo.isFetching}
                              onPress={() => {
                                setImageFailed(false);
                                setImageLoaded(false);
                                void photo.refetch();
                              }}
                            />
                          )}
                        </View>
                      ) : (
                        <Skeleton height={EVIDENCE_HEIGHT} radius={14} />
                      )}
                    </View>
                    <AppText variant="bodyMd">{spotTitle(spotQuery.data, t)}</AppText>
                    <View style={styles.metaRow}>
                      <Chip label={spotStatusLabel(spotQuery.data, t)} size="sm" />
                      <Chip label={t(`legal.${spotQuery.data.legalStatus}`)} size="sm" />
                    </View>
                    {spotQuery.data.description ? (
                      <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                        {spotQuery.data.description}
                      </AppText>
                    ) : null}
                  </>
                ) : spotQuery.isError && !spotGone ? (
                  <View style={styles.photoError}>
                    <AppText variant="bodySm" color={colors.onSurfaceVariant} align="center">
                      {t('spot.loadError')}
                    </AppText>
                    <Button
                      label={t('common.retry')}
                      variant="tonal"
                      size="sm"
                      loading={spotQuery.isFetching}
                      onPress={() => void spotQuery.refetch()}
                    />
                  </View>
                ) : spotQuery.isError ? (
                  <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                    {t('spot.notFound')}
                  </AppText>
                ) : (
                  <Skeleton height={160} radius={14} />
                )}
                <AppText variant="labelSm" color={colors.outline} numberOfLines={1}>
                  {moderationCase.targetId}
                </AppText>
              </Card>
            )}

            <CaseReportsSection caseId={caseId} />

            {/* Resolution */}
            <Card style={styles.card}>
              <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
                {t('mod.case.resolution')}
              </AppText>
              {terminal ? (
                <>
                  <Chip
                    icon={moderationCase.resolutionAction ? ACTION_ICONS[moderationCase.resolutionAction] : 'check'}
                    label={
                      moderationCase.resolutionAction
                        ? t(`mod.outcome.${moderationCase.resolutionAction}`)
                        : t(`mod.filter.${moderationCase.status}`)
                    }
                  />
                  {moderationCase.status === 'EXPIRED' ? (
                    // #814: the spot's review ended in parking-service before a decision.
                    <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                      {t('mod.case.expired')}
                    </AppText>
                  ) : null}
                  {moderationCase.resolutionNote ? (
                    <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                      {moderationCase.resolutionNote}
                    </AppText>
                  ) : null}
                </>
              ) : (
                <>
                  <TextArea
                    label={t('mod.case.noteLabel')}
                    placeholder={t('mod.case.notePlaceholder')}
                    helper={t('mod.case.noteHint')}
                    value={note}
                    onChangeText={setNote}
                    maxLength={MODERATION_NOTE_MAX_LENGTH}
                    minHeight={72}
                  />
                  <Button label={t('mod.case.resolution')} onPress={() => setActionSheet(true)} />
                </>
              )}
            </Card>
          </ScrollView>
        </KeyboardSpace>
      )}

      <OptionSheet
        visible={actionSheet}
        onClose={() => {
          setChosenAction(null);
          setActionSheet(false);
        }}
        title={t('mod.case.resolution')}
        options={availableActions.map((action) => ({
          value: action,
          label: t(`mod.action.${action}`),
          icon: ACTION_ICONS[action],
          ...(action === 'APPROVE' && approveNeedsPhoto
            ? { disabled: true, description: t('mod.case.approveNeedsPhoto') }
            : {}),
          // MARK_RISKY is never offered (E2E-WD-07); its icon stays for decisions stored with it.
          tone: action === 'SUSPEND_USER' || action === 'REJECT' ? ('danger' as const) : ('default' as const),
        }))}
        onSelect={(action) => {
          setChosenAction(action);
          setActionSheet(false);
        }}
        onDismissed={() => {
          // iOS may refuse a second modal while the sheet is still being dismissed (MPROF-21).
          if (chosenAction === null) return;
          setPendingAction(chosenAction);
          setChosenAction(null);
        }}
      />
      <ConfirmModal
        visible={pendingAction !== null}
        title={pendingAction ? t(`mod.action.${pendingAction}`) : ''}
        body={note.trim() ? note.trim() : t('mod.case.confirmBody')}
        confirmLabel={t('common.ok')}
        cancelLabel={t('common.cancel')}
        confirmVariant={pendingAction === 'SUSPEND_USER' ? 'destructive' : 'primary'}
        loading={resolve.isPending}
        onConfirm={() => pendingAction && resolve.mutate(pendingAction)}
        onCancel={() => setPendingAction(null)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  loading: { padding: 20, gap: 12 },
  scroll: { padding: 20, paddingTop: 4, gap: 12 },
  card: { gap: 10 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  reason: { flex: 1 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  photoWrap: {
    height: EVIDENCE_HEIGHT,
    borderRadius: 14,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  photo: { width: '100%', height: '100%' },
  photoError: { alignItems: 'center', gap: 8, padding: 12 },
  spotEnded: { gap: 4 },
});
