import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { PublicSpot } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { SpokenText } from '@/components/ui/Spoken';
import { SpotCard } from '@/components/spots/SpotCard';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { isPhotoRefused, useShareDraftStore } from '../state/shareDraftStore';
import { uploadFailureLabel } from '../uploadFailureLabel';

export interface ReviewStepProps {
  onRetryUpload: () => void;
}

/**
 * Step 4 — the spot exactly as it will appear (preview SpotCard from the
 * draft) + honest lifetime hint + upload-readiness state.
 */
export function ReviewStep({ onRetryUpload }: ReviewStepProps) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const draft = useShareDraftStore();

  // Local view model shaped like the API payload — preview only, never sent.
  const previewSpot: PublicSpot = useMemo(() => {
    const nowIso = new Date().toISOString();
    return {
      id: 'preview',
      mediaId: draft.mediaId ?? 'preview',
      latitude: draft.location?.latitude ?? 0,
      longitude: draft.location?.longitude ?? 0,
      addressText: draft.addressText.trim() || null,
      description: draft.description.trim() || null,
      manualLocationEdited: draft.manualLocationEdited,
      suitableVehicleTypes: draft.vehicleTypes.length > 0 ? draft.vehicleTypes : ['ANY'],
      parkingContext: draft.parkingContext,
      legalStatus: draft.legalStatus ?? 'UNCERTAIN',
      violationReasons: draft.violationReasons,
      status: 'ACTIVE',
      expiresAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }, [draft]);

  const uploadPending = draft.uploadPhase === 'uploading' || draft.uploadPhase === 'scanning';
  // Its line stays for a photo that has become ready here; one that was ready before needs none.
  const [waited, setWaited] = useState(uploadPending);
  if (uploadPending && !waited) setWaited(true);
  const uploadDone = waited && draft.uploadPhase === 'ready';
  const uploadFailed = draft.uploadPhase === 'failed';
  const failureCode = uploadFailed ? draft.uploadErrorCode : null;
  const { uploadRetryAt } = draft;
  // Holds the wait it names: a redraw a minute later would be a new sentence, and said again.
  const failure = useMemo(() => uploadFailureLabel(failureCode, uploadRetryAt, t), [failureCode, uploadRetryAt, t]);
  const uploadCancelled = draft.uploadPhase === 'cancelled';
  const uploadDuplicate = draft.uploadPhase === 'duplicate';
  const uploadOffline = draft.uploadPhase === 'offline';

  return (
    <View style={styles.container}>
      <AppText variant="titleMd" accessibilityRole="header">
        {t('share.review.title')}
      </AppText>
      <SpotCard
        spot={previewSpot}
        photoUri={draft.photo?.uri ?? null}
        preview
        footer={
          // The card leaves these out, but they are published with the spot.
          previewSpot.description || previewSpot.violationReasons.length > 0 ? (
            <>
              {previewSpot.description ? <AppText variant="bodyMd">{previewSpot.description}</AppText> : null}
              {previewSpot.violationReasons.length > 0 ? (
                <View style={styles.reasonChips}>
                  {previewSpot.violationReasons.map((reason) => (
                    <Chip key={reason} icon="alert-outline" label={t(`violation.${reason}`)} size="sm" />
                  ))}
                </View>
              ) : null}
            </>
          ) : undefined
        }
      />
      <Card tone={1} padding={12}>
        <View style={styles.hintRow}>
          <MaterialCommunityIcons name="timer-outline" size={18} color={colors.primaryInk} />
          <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.hintText}>
            {t('share.review.hint')}
          </AppText>
        </View>
      </Card>

      {(uploadPending || uploadDone) && (
        <View style={styles.uploadRow}>
          <MaterialCommunityIcons
            name={uploadDone ? 'check-circle-outline' : 'progress-upload'}
            size={16}
            color={uploadDone ? colors.secondary : colors.onSurfaceVariant}
          />
          <SpokenText
            variant="bodySm"
            color={uploadDone ? colors.secondary : colors.onSurfaceVariant}
            style={styles.uploadText}
            onlyChanges
            spoken={draft.uploadPhase !== 'uploading'}
          >
            {uploadDone
              ? t('share.upload.ready')
              : draft.uploadPhase === 'scanning'
                ? t('share.upload.scanning')
                : t('share.upload.uploading', { percent: Math.round(draft.uploadProgress * 100) })}
          </SpokenText>
        </View>
      )}
      {uploadOffline && (
        <View style={styles.uploadRow}>
          <MaterialCommunityIcons name="wifi-off" size={16} color={colors.tertiary} />
          <SpokenText variant="bodySm" color={colors.tertiary} style={styles.uploadText}>
            {t('share.upload.offline')}
          </SpokenText>
        </View>
      )}
      {uploadFailed && (
        <View style={styles.uploadRow}>
          <MaterialCommunityIcons name="alert-circle-outline" size={16} color={colors.error} />
          <SpokenText variant="bodySm" color={colors.error} style={styles.uploadText}>
            {failure}
          </SpokenText>
          {/* A refused picture needs another one; at a limit a retry later is what helps. */}
          {isPhotoRefused(failureCode) ? (
            <Button
              label={t('share.review.changePhoto')}
              variant="tonal"
              size="sm"
              block={false}
              onPress={() => useShareDraftStore.getState().setStep('photo')}
            />
          ) : (
            <Button label={t('common.retry')} variant="tonal" size="sm" block={false} onPress={onRetryUpload} />
          )}
        </View>
      )}
      {uploadDuplicate && (
        <View style={styles.uploadRow}>
          <MaterialCommunityIcons name="alert-circle-outline" size={16} color={colors.error} />
          <SpokenText variant="bodySm" color={colors.error} style={styles.uploadText}>
            {t('share.upload.duplicate')}
          </SpokenText>
          <Button
            label={t('share.review.changePhoto')}
            variant="tonal"
            size="sm"
            block={false}
            onPress={() => useShareDraftStore.getState().setStep('photo')}
          />
        </View>
      )}
      {uploadCancelled && (
        <View style={styles.uploadRow}>
          <MaterialCommunityIcons name="close-circle-outline" size={16} color={colors.onSurfaceVariant} />
          <SpokenText variant="bodySm" color={colors.onSurfaceVariant} style={styles.uploadText}>
            {t('share.upload.cancelled')}
          </SpokenText>
          <Button label={t('common.retry')} variant="tonal" size="sm" block={false} onPress={onRetryUpload} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12 },
  hintRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  hintText: { flex: 1 },
  // With large text the button goes below the words, which would be left a few letters wide beside it.
  uploadRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  uploadText: { flexGrow: 1, flexShrink: 1, flexBasis: 130 },
  reasonChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
});
