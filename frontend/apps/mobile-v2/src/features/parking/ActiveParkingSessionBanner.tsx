import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isParkioApiError } from '@parkio/api-client';
import type { ParkingSessionResponse } from '@parkio/types';
import { needsActiveConfirmation } from '@parkio/validation';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { Glass } from '@/components/ui/Glass';
import { IconButton } from '@/components/ui/IconButton';
import { Skeleton } from '@/components/ui/Skeleton';
import { Spoken, SpokenText } from '@/components/ui/Spoken';
import { sentences } from '@/components/ui/announce';
import { parkingKeys } from '@/data/keys';
import {
  activeParkingSessionQueryOptions,
  parkingSessionLifecycleConfigQueryOptions,
} from '@/data/query-options/parking';
import { useToast } from '@/providers/ToastProvider';
import { useAuthStore } from '@/state/authStore';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { usePlaceJustLeftStore } from '@/features/share/placeJustLeftStore';
import { parkingApi } from '@/services/api';
import { describeApiError } from '@/lib/apiErrors';
import { formatClock } from '@/lib/time';
import { serverDeadline } from '@/services/serverClock';
import { LastKnownParkedCar } from './LastKnownParkedCar';
import { formatElapsedFromStartedAt } from './elapsedDuration';
import { useLastKnownParkedCar } from './parkedCarCopy';
import { useActiveParkingSession } from './useActiveParkingSession';
import { useNowTicker } from './useNowTicker';
import { useParkingLocationActions } from './useParkingLocationActions';
import {
  PARKING_SESSION_NOT_ACTIVE,
  PARKING_SESSION_NOT_FOUND,
  useTerminalParkingSession,
  type TerminalParkingOp,
  type TerminalParkingPhase,
} from './useTerminalParkingSession';

/**
 * Map chrome strip for the ACTIVE ParkingSession.
 * Parity with web: stale confirmation, second leave confirm, location actions.
 */
export function ActiveParkingSessionBanner() {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const queryClient = useQueryClient();
  const toast = useToast();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const query = useActiveParkingSession();
  const lastKnown = useLastKnownParkedCar(query);
  const lifecycleConfig = useQuery({
    ...parkingSessionLifecycleConfigQueryOptions(),
    enabled: Boolean(userId),
  });
  const sessionId = query.data?.id ?? null;
  const offerPlace = usePlaceJustLeftStore((s) => s.offer);
  const forgetPlace = usePlaceJustLeftStore((s) => s.forget);
  // When the driver said "I left"; null for "I already left", which can be a day ago.
  const leftAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (sessionId) forgetPlace();
  }, [forgetPlace, sessionId]);
  const onEnded = useCallback(
    (_op: TerminalParkingOp, result: ParkingSessionResponse) => {
      // The record of a claim says whether ending it took the claim back, whichever button ended it.
      if (result.claimUndoResult === 'SPOT_REOPENED') {
        toast.show(t('parkingSession.cancel.spotReopened'), 'success');
        if (result.spotId) {
          // The server refuses another claim of it by this driver: offer none. Kept until sign-out,
          // also while no page reads it.
          const givenBack = parkingKeys.spotGivenBack(result.spotId);
          queryClient.setQueryDefaults(givenBack, { gcTime: Infinity });
          queryClient.setQueryData(givenBack, true);
        }
      } else if (result.claimUndoResult === 'SPOT_STAYS_TAKEN') {
        toast.show(t('parkingSession.cancel.spotStaysTaken'), 'neutral');
      }
      // A claim that is taken back ends as cancelled: that place is somebody else's share again.
      if (result.status === 'COMPLETED' && leftAtRef.current !== null) {
        offerPlace(result, leftAtRef.current);
      }
    },
    [offerPlace, queryClient, t, toast],
  );
  const terminal = useTerminalParkingSession(sessionId, { onEnded });
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [completeConfirmOpen, setCompleteConfirmOpen] = useState(false);
  const [staleLeaveConfirmOpen, setStaleLeaveConfirmOpen] = useState(false);
  const [confirmingActive, setConfirmingActive] = useState(false);

  const locationActions = useParkingLocationActions({
    sessionId,
    latitude: query.data?.latitude,
    longitude: query.data?.longitude,
    terminalBusy: terminal.busy || confirmingActive,
  });

  const tickerEnabled = Boolean(query.data) && query.data?.status === 'ACTIVE';
  const now = useNowTicker(tickerEnabled);
  const confirmAfterMs = lifecycleConfig.data?.confirmAfterMs;
  const requiresActiveConfirmation = Boolean(
    query.data &&
      confirmAfterMs != null &&
      needsActiveConfirmation(query.data, confirmAfterMs, now),
  );

  const confirmStillParked = useCallback(async () => {
    if (!query.data || confirmingActive || terminal.busy) return;
    setConfirmingActive(true);
    // The request can outlast the session: its answer, or its failure, is not the next account's.
    const { sessionEpoch } = useAuthStore.getState();
    const sameSession = () => useAuthStore.getState().sessionEpoch === sessionEpoch;
    try {
      const updated = await parkingApi.confirmActiveParkingSession(query.data.id);
      if (!sameSession()) return;
      queryClient.setQueryData(parkingKeys.activeSession(), updated);
      await queryClient.invalidateQueries({ queryKey: activeParkingSessionQueryOptions().queryKey });
    } catch (error) {
      if (!sameSession()) return;
      if (
        isParkioApiError(error) &&
        (error.code === PARKING_SESSION_NOT_ACTIVE || error.code === PARKING_SESSION_NOT_FOUND)
      ) {
        queryClient.setQueryData(parkingKeys.activeSession(), null);
        await queryClient.invalidateQueries({ queryKey: activeParkingSessionQueryOptions().queryKey });
      } else {
        // Any other failure left the session unconfirmed: say so instead of swallowing it (#677).
        toast.show(t('parkingSession.stale.confirmError'), 'error');
      }
    } finally {
      setConfirmingActive(false);
    }
  }, [confirmingActive, query.data, queryClient, t, terminal.busy, toast]);

  if (lastKnown) {
    return (
      <Glass radius={16}>
        <LastKnownParkedCar
          car={lastKnown}
          // A paused query loads by itself on reconnect.
          onRetry={query.fetchStatus === 'paused' ? undefined : () => void query.refetch()}
          retrying={query.fetchStatus === 'fetching'}
        />
      </Glass>
    );
  }

  // Started offline, the query waits paused: say so, it loads by itself on reconnect.
  if (query.isPending && query.fetchStatus === 'paused') {
    return (
      <Glass radius={16}>
        <View style={styles.row}>
          <View style={[styles.iconBubble, { backgroundColor: colors.surfaceContainer2 }]}>
            <MaterialCommunityIcons name="wifi-off" size={18} color={colors.tertiary} />
          </View>
          <View style={styles.labels}>
            <AppText variant="bodySm" numberOfLines={1} style={styles.title}>
              {t('parkingSession.error')}
            </AppText>
            <AppText variant="labelSm" color={colors.onSurfaceVariant} numberOfLines={2}>
              {t('map.state.offline')}
            </AppText>
          </View>
        </View>
      </Glass>
    );
  }

  if (query.isPending) {
    return (
      <Glass radius={16}>
        <View
          style={styles.row}
          accessibilityRole="progressbar"
          accessibilityLabel={t('parkingSession.loading')}
        >
          <Skeleton width={34} height={34} radius={17} />
          <View style={styles.labels}>
            <Skeleton height={14} radius={4} />
            <Skeleton height={12} radius={4} style={styles.leadSkeleton} />
          </View>
        </View>
      </Glass>
    );
  }

  // A failed refresh keeps the record on screen, with its actions (MM-2); see the line in the card.
  if (query.isError && !query.data) {
    const reason = describeApiError(query.error, t).message;
    return (
      <Glass radius={16}>
        <View style={styles.row}>
          <View style={[styles.iconBubble, { backgroundColor: colors.surfaceContainer2 }]}>
            <MaterialCommunityIcons name="car-off" size={18} color={colors.tertiary} />
          </View>
          <Spoken message={sentences(t('parkingSession.error'), reason)} style={styles.labels}>
            <AppText variant="bodySm" numberOfLines={1} style={styles.title}>
              {t('parkingSession.error')}
            </AppText>
            <AppText variant="labelSm" color={colors.onSurfaceVariant}>
              {reason}
            </AppText>
          </Spoken>
          <Button
            label={t('common.retry')}
            size="sm"
            variant="tonal"
            onPress={() => void query.refetch()}
          />
        </View>
      </Glass>
    );
  }

  if (!query.data) {
    return null;
  }

  const session = query.data;
  const elapsed = formatElapsedFromStartedAt(session.startedAt, now);
  const busy = terminal.busy || confirmingActive;
  const status = terminalStatusCopy(terminal.phase, t);
  // Only an unclear outcome blocks the other button: a refusal, or a press without a network, ended nothing.
  // A key kept while offline belongs to an earlier request whose outcome is still unclear.
  const offline = terminal.phase === 'offline';
  const completeBlocked =
    busy || terminal.phase === 'ambiguousCancel' || (offline && terminal.cancelKey !== null);
  const cancelBlocked =
    busy || terminal.phase === 'ambiguousComplete' || (offline && terminal.completeKey !== null);
  // A record that claimed a community spot: ending it inside its window reopens the spot.
  const claimUndoUntil = session.spotId ? (session.claimUndoableUntil ?? null) : null;
  // The window is the server's: counted on its time, so a wrong phone clock neither hides the
  // undo nor promises it too long (review N1). The ticker re-renders this every second.
  const claimUndo = claimUndoUntil !== null ? serverDeadline(claimUndoUntil) : null;
  const claimUndoOpen = claimUndo !== null && claimUndo.leftMs > 0;
  const cancelConfirmBody = !session.spotId
    ? t('parkingSession.cancel.confirmBody')
    : claimUndoOpen
      ? t('parkingSession.cancel.confirmBodyUndo')
      : t('parkingSession.cancel.confirmBodyStaysTaken');

  return (
    <Glass radius={16} key={`active-session:${userId ?? 'anon'}:${session.id}`}>
      <View style={styles.column} testID="active-parking-session">
        <View style={styles.row}>
          <View style={[styles.iconBubble, { backgroundColor: colors.primaryFixed }]}>
            <MaterialCommunityIcons name="car-outline" size={18} color={colors.primaryInk} />
          </View>
          <View style={styles.labels}>
            <AppText variant="bodySm" numberOfLines={1} style={styles.title}>
              {t('parkingSession.active.title')}
            </AppText>
            <AppText
              variant="labelSm"
              color={colors.onSurfaceVariant}
              numberOfLines={1}
              tabular
              accessibilityLabel={t('parkingSession.active.elapsedA11y', { duration: elapsed })}
              testID="active-parking-elapsed"
            >
              {t('parkingSession.active.elapsed', { duration: elapsed })}
            </AppText>
          </View>
          <Chip label={t('parkingSession.active.status')} selected size="sm" />
        </View>

        {claimUndoOpen && claimUndo ? (
          <AppText
            variant="labelSm"
            color={colors.onSurfaceVariant}
            numberOfLines={3}
            testID="active-parking-claim-undo"
          >
            {t('parkingSession.claimUndo.until', {
              // On the phone's own clock, so "until" matches the time the user sees.
              time: formatClock(new Date(claimUndo.onPhoneClockMs).toISOString()),
            })}
          </AppText>
        ) : null}

        {query.isError ? (
          <View style={styles.statusRow} testID="active-parking-refresh-error">
            <SpokenText
              variant="labelSm"
              color={colors.onSurfaceVariant}
              numberOfLines={2}
              style={styles.flexGrow}
            >
              {t('parkingSession.error')}
            </SpokenText>
            <Button
              label={t('common.retry')}
              size="sm"
              variant="tonal"
              block={false}
              loading={query.isFetching}
              onPress={() => void query.refetch()}
            />
          </View>
        ) : null}

        {status ? (
          <View style={styles.statusRow} testID="active-parking-terminal-status">
            <SpokenText variant="labelSm" color={colors.onSurfaceVariant} style={styles.flexGrow}>
              {status.body}
            </SpokenText>
            {(terminal.phase === 'ambiguousComplete' ||
              terminal.phase === 'ambiguousCancel' ||
              terminal.phase === 'rejected' ||
              terminal.phase === 'offline') && (
              <Button
                label={t('parkingSession.terminal.retry')}
                size="sm"
                variant="tonal"
                disabled={busy}
                onPress={() => void terminal.retry()}
                accessibilityHint={
                  terminal.operation === 'cancel'
                    ? t('parkingSession.cancel.retryA11y')
                    : t('parkingSession.complete.retryA11y')
                }
              />
            )}
          </View>
        ) : null}

        {/* The way to the car stays open next to the question (D-P17); only ending waits for it. */}
        <View style={styles.utilityRow} testID="active-parking-location-actions">
          <IconButton
            icon="navigation-variant-outline"
            size={40}
            variant="surface"
            disabled={locationActions.navigateDisabled || busy}
            accessibilityLabel={t('parkingSession.navigate.a11y')}
            onPress={() => void locationActions.navigate()}
          />
          <IconButton
            icon="share-variant-outline"
            size={40}
            variant="surface"
            disabled={locationActions.shareDisabled || busy}
            accessibilityLabel={t('parkingSession.share.a11y')}
            onPress={() => void locationActions.share()}
          />
        </View>

        {requiresActiveConfirmation ? (
          <View style={styles.staleBox} testID="active-parking-stale-confirm">
            <AppText variant="labelSm" numberOfLines={3}>
              {t('parkingSession.stale.prompt')}
            </AppText>
            <View style={styles.actions}>
              <Button
                label={
                  confirmingActive
                    ? t('parkingSession.stale.confirmBusy')
                    : t('parkingSession.stale.stillParked')
                }
                size="sm"
                loading={confirmingActive}
                disabled={busy}
                onPress={() => void confirmStillParked()}
                style={styles.flexGrow}
                testID="active-parking-still-parked"
              />
              <Button
                label={t('parkingSession.stale.alreadyLeft')}
                size="sm"
                variant="tonal"
                disabled={busy}
                onPress={() => setStaleLeaveConfirmOpen(true)}
                style={styles.flexGrow}
                testID="active-parking-already-left"
              />
            </View>
          </View>
        ) : (
          <View style={styles.actions}>
            <Button
              label={
                terminal.phase === 'completing' || terminal.phase === 'reconciling'
                  ? t('parkingSession.complete.busy')
                  : t('parkingSession.complete.cta')
              }
              size="sm"
              loading={terminal.phase === 'completing' || terminal.phase === 'reconciling'}
              disabled={completeBlocked || locationActions.busy}
              onPress={() => setCompleteConfirmOpen(true)}
              accessibilityHint={t('parkingSession.complete.a11y')}
              style={styles.flexGrow}
              testID="active-parking-leave"
            />
            <Button
              label={
                terminal.phase === 'cancelling'
                  ? t('parkingSession.cancel.busy')
                  : t('parkingSession.cancel.cta')
              }
              size="sm"
              variant="ghost"
              loading={terminal.phase === 'cancelling'}
              disabled={cancelBlocked || locationActions.busy}
              onPress={() => setCancelConfirmOpen(true)}
              accessibilityHint={t('parkingSession.cancel.a11y')}
              style={styles.flexGrow}
            />
          </View>
        )}
      </View>

      <ConfirmModal
        visible={completeConfirmOpen}
        title={t('parkingSession.complete.confirmTitle')}
        body={t(
          claimUndoOpen ? 'parkingSession.complete.confirmBodyUndo' : 'parkingSession.complete.confirmBody',
        )}
        confirmLabel={t('parkingSession.complete.confirmCta')}
        cancelLabel={t('parkingSession.keepSession')}
        loading={terminal.phase === 'completing' || terminal.phase === 'reconciling'}
        onConfirm={() => {
          setCompleteConfirmOpen(false);
          leftAtRef.current = Date.now();
          void terminal.complete(session.id);
        }}
        onCancel={() => {
          if (!busy) setCompleteConfirmOpen(false);
        }}
      />

      <ConfirmModal
        visible={staleLeaveConfirmOpen}
        title={t('parkingSession.stale.leaveTitle')}
        body={t('parkingSession.stale.leaveBody')}
        confirmLabel={t('parkingSession.stale.leaveConfirmCta')}
        cancelLabel={t('parkingSession.stale.leaveCancel')}
        loading={terminal.phase === 'completing' || terminal.phase === 'reconciling'}
        onConfirm={() => {
          setStaleLeaveConfirmOpen(false);
          leftAtRef.current = null;
          void terminal.complete(session.id);
        }}
        onCancel={() => {
          if (!busy) setStaleLeaveConfirmOpen(false);
        }}
      />

      <ConfirmModal
        visible={cancelConfirmOpen}
        title={t('parkingSession.cancel.confirmTitle')}
        body={cancelConfirmBody}
        confirmLabel={t('parkingSession.cancel.confirmCta')}
        cancelLabel={t('parkingSession.cancel.keep')}
        confirmVariant="destructive"
        loading={terminal.phase === 'cancelling'}
        onConfirm={() => {
          setCancelConfirmOpen(false);
          void terminal.cancel(session.id);
        }}
        onCancel={() => {
          if (!busy) setCancelConfirmOpen(false);
        }}
      />
    </Glass>
  );
}

function terminalStatusCopy(
  phase: TerminalParkingPhase,
  t: ReturnType<typeof useT>,
): { body: string } | null {
  switch (phase) {
    case 'reconciling':
      return { body: t('parkingSession.terminal.reconciling') };
    case 'ambiguousComplete':
      return { body: t('parkingSession.complete.ambiguousBody') };
    case 'ambiguousCancel':
      return { body: t('parkingSession.cancel.ambiguousBody') };
    case 'rejected':
      return { body: t('parkingSession.terminal.rejectedBody') };
    case 'offline':
      return { body: t('parkingSession.terminal.offlineBody') };
    default:
      return null;
  }
}

const styles = StyleSheet.create({
  column: {
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  utilityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
  },
  staleBox: {
    gap: 8,
  },
  flexGrow: { flexGrow: 1, flexBasis: 0 },
  iconBubble: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  labels: { flex: 1, gap: 1 },
  title: { fontFamily: 'Inter_600SemiBold' },
  leadSkeleton: { marginTop: 4, width: '70%' },
});
