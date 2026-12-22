import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query';
import { NetworkError, TimeoutError, createIdempotencyKey, isParkioApiError } from '@parkio/api-client';
import type {
  ModerationReason,
  ParkingSessionResponse,
  PublicSpot,
  VerificationResult,
} from '@parkio/types';
import { MODERATION_REASONS, VERIFICATION_RESULTS, isCommunityWarning } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { IconButton } from '@/components/ui/IconButton';
import { OptionSheet } from '@/components/ui/OptionSheet';
import { Sheet } from '@/components/ui/Sheet';
import { Skeleton } from '@/components/ui/Skeleton';
import { TextArea } from '@/components/ui/TextArea';
import { parkingKeys, reportsKeys } from '@/data/keys';
import { useOwnSpot } from '@/features/spots/useOwnSpot';
import { useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { moderationApi, parkingApi } from '@/services/api';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

export interface SpotActionsProps {
  spotId: string;
  /** peek = Doğrula + Buraya park ettim side by side; bar = all three (detail/expanded). */
  variant: 'peek' | 'bar';
  /** Called after a state-changing action succeeds (close sheets, refresh). */
  onActionDone?: () => void;
  /**
   * Called after this user's claim of the spot succeeded, with the claim answer when one arrived
   * (a claim whose answer was lost and was recognised by its session has none).
   */
  onClaimed?: (claimed?: PublicSpot) => void;
  /** The spot's position; lets a claim whose answer was lost be recognised by its session. */
  position?: { latitude: number; longitude: number };
  /** The spot answer's owner flag; `false` spares the reads that find the caller's own spots. */
  viewerOwnsSpot?: boolean | null;
  /** The spot's community warning: the verify sheet says what one more report does. */
  communityWarning?: string | null;
}

const VERIFY_ICONS: Record<VerificationResult, React.ComponentProps<typeof IconButton>['icon']> = {
  AVAILABLE: 'check-circle-outline',
  FILLED: 'car-off',
  INVALID: 'close-circle-outline',
  ILLEGAL_OR_RISKY: 'alert-octagon-outline',
  WRONG_VEHICLE_SIZE: 'arrow-expand-horizontal',
};

/**
 * The three free spot actions (brief §2.1): Verify (result chooser), Claim
 * ("Buraya park ettim" confirm), Report (reason + optional note). Owns its sheets and
 * mutations; invalidates nearby/spot caches on success.
 *
 * The owner may neither verify nor claim their own spot (OWNER_CANNOT_VERIFY /
 * OWNER_CANNOT_CLAIM). The public spot carries no owner id, so, as on the detail
 * screen, the owner is recognised by the spot being one of their own; they are told
 * why instead of offered the two actions (#810). Until that list answers, the actions
 * show and the server's guard still applies.
 */
// A claim starts a COMMUNITY session at the spot's exact coordinates (parking-service).
const SAME_POSITION_DEGREES = 1e-6;
/** How long a claim whose answer was lost offline waits for the connection before it gives up. */
const ONLINE_WAIT_MS = 30_000;
/** The read before a claim must not hold up the claim (Cancel and Back are blocked meanwhile). */
const SESSION_READ_BEFORE_CLAIM_MS = 5_000;
/** The moderation service refuses a longer report description. */
const REPORT_NOTE_MAX_LENGTH = 1000;

/** No answer, or a gateway that gave up on the service: the claim may still have been made. */
function isLostAnswer(error: unknown): boolean {
  return (
    error instanceof NetworkError ||
    error instanceof TimeoutError ||
    (isParkioApiError(error) && (error.status === 502 || error.status === 504))
  );
}

function waitForOnline(timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (onlineManager.isOnline()) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => {
      unsubscribe();
      resolve(false);
    }, timeoutMs);
    const unsubscribe = onlineManager.subscribe((online) => {
      if (online) {
        clearTimeout(timer);
        unsubscribe();
        resolve(true);
      }
    });
  });
}

export function SpotActions({
  spotId,
  variant,
  onActionDone,
  onClaimed,
  position,
  viewerOwnsSpot,
  communityWarning,
}: SpotActionsProps) {
  const t = useT();
  const theme = useTheme();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { ownership } = useOwnSpot(spotId, viewerOwnsSpot);
  const isOwnSpot = ownership === 'own';
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [claimOpen, setClaimOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState<ModerationReason | null>(null);
  const [reportNote, setReportNote] = useState('');
  // Mutation state changes only after a render; a second tap in the same frame must not send again.
  const verifyInFlight = useRef(false);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: parkingKeys.nearbyRoot() });
    void queryClient.invalidateQueries({ queryKey: parkingKeys.spot(spotId) });
    void queryClient.invalidateQueries({ queryKey: parkingKeys.mySpots() });
    // Community claim creates an ACTIVE COMMUNITY session — surface it without restart.
    void queryClient.invalidateQueries({ queryKey: parkingKeys.activeSession() });
  };

  const verifyMutation = useMutation({
    mutationFn: (result: VerificationResult) =>
      parkingApi.verifySpot(spotId, { result }, createIdempotencyKey()),
    onSettled: () => {
      verifyInFlight.current = false;
    },
    onSuccess: () => {
      toast.show(t('spot.verify.success'), 'success');
      invalidate();
      setVerifyOpen(false);
      onActionDone?.();
    },
    onError: (error) => {
      setVerifyOpen(false);
      toast.show(describeApiError(error, t).message, 'error');
      // The refusal usually means the spot changed (taken, expired), so load its current state.
      invalidate();
    },
  });

  const claimMutation = useMutation({
    mutationFn: async (): Promise<PublicSpot | undefined> => {
      const beforeClaim = await sessionBeforeClaim();
      try {
        return await parkingApi.claimSpot(spotId, createIdempotencyKey());
      } catch (error) {
        // A lost answer may hide a claim the server made: a new session at the spot is the proof.
        if (beforeClaim !== undefined && isLostAnswer(error) && (await claimLandedAfter(beforeClaim))) {
          return undefined;
        }
        throw error;
      }
    },
    onSuccess: (claimed) => {
      toast.show(t('spot.claim.success'), 'success');
      invalidate();
      setClaimOpen(false);
      onClaimed?.(claimed);
      onActionDone?.();
    },
    onError: (error) => {
      setClaimOpen(false);
      toast.show(describeApiError(error, t).message, 'error');
      invalidate();
    },
  });

  /**
   * The id of the active session before the claim (null: none), or undefined when the claim
   * cannot be checked afterwards: no spot position, offline before sending, or unknown session.
   */
  async function sessionBeforeClaim(): Promise<string | null | undefined> {
    if (!position || !onlineManager.isOnline()) return undefined;
    const cached = queryClient.getQueryData<ParkingSessionResponse | null>(parkingKeys.activeSession());
    if (cached !== undefined) return cached?.id ?? null;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), SESSION_READ_BEFORE_CLAIM_MS);
    try {
      return (await parkingApi.getActiveParkingSession(abort.signal))?.id ?? null;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  async function claimLandedAfter(beforeId: string | null): Promise<boolean> {
    if (!position || !(await waitForOnline(ONLINE_WAIT_MS))) return false;
    try {
      const active = await parkingApi.getActiveParkingSession();
      // The server refuses a claim while a session is active, so only a new session can be this claim.
      return (
        active != null &&
        active.id !== beforeId &&
        active.status === 'ACTIVE' &&
        active.parkingSource === 'COMMUNITY' &&
        Math.abs(active.latitude - position.latitude) < SAME_POSITION_DEGREES &&
        Math.abs(active.longitude - position.longitude) < SAME_POSITION_DEGREES
      );
    } catch {
      return false;
    }
  }

  const reportMutation = useMutation({
    mutationFn: (input: { reason: ModerationReason; description?: string }) =>
      moderationApi.createReport({
        targetType: 'PARKING_SPOT',
        targetId: spotId,
        reason: input.reason,
        ...(input.description ? { description: input.description } : {}),
      }),
    onSuccess: () => {
      toast.show(t('spot.report.success'), 'success');
      void queryClient.invalidateQueries({ queryKey: reportsKeys.all });
      closeReport();
      onActionDone?.();
    },
    onError: (error) => {
      // A spot that is gone, or a report the server will not take from this user, gets the same
      // answer on every try: say why and close instead of keeping a submit that cannot succeed.
      if (!isParkioApiError(error) || (error.status !== 403 && error.status !== 404)) return;
      // The catalogue's 403 sentence is about permissions in general; say it about this report.
      toast.show(
        error.status === 403 ? t('spot.report.forbidden') : describeApiError(error, t).message,
        'error',
      );
      closeReport();
      if (error.status === 404) {
        void queryClient.invalidateQueries({ queryKey: parkingKeys.spot(spotId) });
      }
    },
  });

  const closeReport = () => {
    setReportOpen(false);
    setReportReason(null);
    setReportNote('');
    reportMutation.reset();
  };

  const selectVerification = (result: VerificationResult) => {
    if (verifyInFlight.current) return;
    verifyInFlight.current = true;
    verifyMutation.mutate(result);
  };

  const ownSpotNote = (
    <AppText variant="bodySm" color={theme.colors.onSurfaceVariant} style={styles.flexGrow}>
      {t('spot.ownSpotNote')}
    </AppText>
  );

  const actionButtons = (
    <>
      <Button label={t('spot.verify')} size="md" onPress={() => setVerifyOpen(true)} style={styles.verify} />
      <Button
        label={t('spot.claim')}
        size="md"
        variant="tonal"
        onPress={() => setClaimOpen(true)}
        style={styles.claim}
      />
    </>
  );

  return (
    <>
      {ownership === 'unknown' ? (
        // Neither the owner note nor actions the owner may not use, in the actions' own height.
        <View style={variant === 'peek' ? styles.peekRow : styles.barRow} testID="spot-actions-pending">
          <Skeleton height={44} radius={22} style={styles.flex} />
        </View>
      ) : isOwnSpot && variant === 'peek' ? (
        ownSpotNote
      ) : isOwnSpot ? (
        // The server refuses a report of one's own spot.
        <View style={styles.barRow}>{ownSpotNote}</View>
      ) : variant === 'peek' ? (
        <View style={styles.peekRow}>
          {actionButtons}
        </View>
      ) : (
        <View style={styles.barRow}>
          <View style={styles.barActions}>{actionButtons}</View>
          <IconButton
            icon="flag-outline"
            variant="destructiveGhost"
            accessibilityLabel={t('spot.report')}
            onPress={() => setReportOpen(true)}
          />
        </View>
      )}

      {/* Verify result chooser. */}
      <OptionSheet
        visible={verifyOpen}
        onClose={() => {
          // Closing would not stop a verification that is already on its way.
          if (!verifyInFlight.current) setVerifyOpen(false);
        }}
        title={t('spot.verifySheet.title')}
        hint={`${t('spot.verifySheet.hint')} ${t(
          isCommunityWarning(communityWarning)
            ? 'spot.verifySheet.reportEffectWarned'
            : 'spot.verifySheet.reportEffect',
        )}`}
        options={VERIFICATION_RESULTS.map((result) => ({
          value: result,
          label: t(`spot.verifyResult.${result}`),
          icon: VERIFY_ICONS[result],
          tone: result === 'ILLEGAL_OR_RISKY' ? ('danger' as const) : ('default' as const),
        }))}
        selected={verifyMutation.isPending ? verifyMutation.variables : null}
        onSelect={selectVerification}
      />

      {/* Claim confirm. */}
      <ConfirmModal
        visible={claimOpen}
        title={t('spot.claim.confirmTitle')}
        body={t('spot.claim.confirmBody')}
        confirmLabel={t('spot.claim.confirmCta')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => claimMutation.mutate()}
        onCancel={() => setClaimOpen(false)}
        loading={claimMutation.isPending}
      />

      {/* Report: reason list, then optional note. */}
      <OptionSheet
        visible={reportOpen && reportReason === null}
        onClose={closeReport}
        title={t('spot.report.title')}
        options={MODERATION_REASONS.map((reason) => ({
          value: reason,
          label: t(`report.${reason}`),
          tone:
            reason === 'ILLEGAL_OR_RISKY' || reason === 'ABUSE_REPORT'
              ? ('danger' as const)
              : ('default' as const),
        }))}
        onSelect={(reason) => setReportReason(reason)}
      />
      <Sheet
        visible={reportOpen && reportReason !== null}
        onClose={closeReport}
        title={reportReason ? t(`report.${reportReason}`) : t('spot.report.title')}
      >
        <TextArea
          label={t('spot.report.descriptionLabel')}
          placeholder={t('spot.report.descriptionPlaceholder')}
          value={reportNote}
          onChangeText={setReportNote}
          maxLength={REPORT_NOTE_MAX_LENGTH}
          minHeight={88}
        />
        {reportMutation.isError ? (
          <AppText variant="bodySm" color={theme.colors.error} accessibilityLiveRegion="polite">
            {describeApiError(reportMutation.error, t).message}
          </AppText>
        ) : null}
        <Button
          label={t('spot.report.submit')}
          variant="destructive"
          loading={reportMutation.isPending}
          onPress={() =>
            reportReason &&
            reportMutation.mutate({ reason: reportReason, description: reportNote.trim() || undefined })
          }
        />
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  // One line even with larger system text: the peek has a fixed height, and a second line would hide
  // the claim button below it. On a 360 pt screen both labels fit up to about 1.4 times the text size.
  peekRow: { flexDirection: 'row', gap: 8 },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  // With larger system text the two labels no longer fit side by side and go below each other.
  barActions: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  // Each button starts from the width of its own label: in two equal halves the longer claim
  // label is cut off on a 360 pt screen while "Doğrula" has room to spare.
  verify: { flexGrow: 1, paddingHorizontal: 10 },
  claim: { flexGrow: 1, flexShrink: 1, paddingHorizontal: 10 },
  flex: { flex: 1 },
  flexGrow: { flexGrow: 1, flexBasis: 0 },
});
