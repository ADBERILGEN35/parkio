import { useMemo } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { SpokenText } from '@/components/ui/Spoken';
import { FreshnessRing } from '@/components/spots/FreshnessRing';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { PhotoNotes } from '../components/PhotoNotes';
import { isPhotoRefused, useShareDraftStore } from '../state/shareDraftStore';
import { uploadFailureLabel } from '../uploadFailureLabel';

export interface PhotoStepProps {
  onRetake: () => void;
  onPickGallery: () => void;
  onCancelUpload: () => void;
  onRetryUpload: () => void;
}

/**
 * Step 1 — the captured photo and live upload status.
 */
export function PhotoStep({ onRetake, onPickGallery, onCancelUpload, onRetryUpload }: PhotoStepProps) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const photo = useShareDraftStore((s) => s.photo);
  const phase = useShareDraftStore((s) => s.uploadPhase);
  const progress = useShareDraftStore((s) => s.uploadProgress);
  const errorCode = useShareDraftStore((s) => s.uploadErrorCode);
  const retryAt = useShareDraftStore((s) => s.uploadRetryAt);
  // The server refused this picture: a retry gets the same answer, another picture may not. At
  // the daily limit another picture is refused too; a retry later works.
  const refused = phase === 'duplicate' || (phase === 'failed' && isPhotoRefused(errorCode));
  // Holds the wait it names: a redraw a minute later would be a new sentence, and said again.
  const failure = useMemo(() => uploadFailureLabel(errorCode, retryAt, t), [errorCode, retryAt, t]);

  const status = (() => {
    switch (phase) {
      case 'uploading':
        return {
          icon: null,
          label: t('share.upload.uploading', { percent: Math.round(progress * 100) }),
          tone: colors.onSurfaceVariant,
        };
      case 'scanning':
        return { icon: 'shield-search' as const, label: t('share.upload.scanning'), tone: colors.onSurfaceVariant };
      case 'ready':
        return { icon: 'check-circle-outline' as const, label: t('share.upload.ready'), tone: colors.secondary };
      case 'failed':
        return {
          icon: 'alert-circle-outline' as const,
          label: failure,
          tone: colors.error,
        };
      case 'duplicate':
        return { icon: 'alert-circle-outline' as const, label: t('share.upload.duplicate'), tone: colors.error };
      case 'offline':
        return { icon: 'wifi-off' as const, label: t('share.upload.offline'), tone: colors.tertiary };
      case 'cancelled':
        return { icon: 'close-circle-outline' as const, label: t('share.upload.cancelled'), tone: colors.onSurfaceVariant };
      default:
        return { icon: 'progress-upload' as const, label: t('share.upload.preparing'), tone: colors.onSurfaceVariant };
    }
  })();

  return (
    <View style={styles.container}>
      <View style={[styles.photoCard, { backgroundColor: colors.surfaceContainer2 }]}>
        {photo ? (
          <Image
            testID="share-draft-photo"
            key={`${photo.uri}:${photo.revision ?? 0}`}
            source={{ uri: photo.uri }}
            style={styles.photo}
            resizeMode="contain"
          />
        ) : (
          <View style={styles.photoFallback}>
            <MaterialCommunityIcons name="camera-outline" size={38} color={colors.outline} />
            <AppText variant="bodyMd" color={colors.onSurfaceVariant}>
              {t('share.photoMissing')}
            </AppText>
          </View>
        )}
      </View>

      {photo && (
        <Card tone={1} padding={14} style={styles.statusCard}>
          <View style={styles.statusRow}>
            {phase === 'uploading' ? (
              <FreshnessRing fraction={progress} size={28} strokeWidth={2.5} color={colors.primary} />
            ) : status.icon ? (
              <MaterialCommunityIcons name={status.icon} size={22} color={status.tone} />
            ) : null}
            <SpokenText
              variant="bodySm"
              color={status.tone}
              style={styles.statusLabel}
              onlyChanges
              // A percentage on its way is no news.
              spoken={phase !== 'uploading'}
            >
              {status.label}
            </SpokenText>
            {phase === 'uploading' && (
              <Button label={t('common.cancel')} variant="ghost" size="sm" block={false} onPress={onCancelUpload} />
            )}
            {refused ? (
              <Button
                label={t('share.upload.chooseAnother')}
                variant="tonal"
                size="sm"
                block={false}
                onPress={onPickGallery}
              />
            ) : phase === 'failed' || phase === 'cancelled' ? (
              <Button label={t('common.retry')} variant="tonal" size="sm" block={false} onPress={onRetryUpload} />
            ) : null}
          </View>
        </Card>
      )}

      <View style={styles.actions}>
        <Button
          label={t('share.camera.retake')}
          variant="tonal"
          size="md"
          icon="camera-outline"
          onPress={onRetake}
        />
        <Button
          label={t('share.source.gallery')}
          variant="ghost"
          size="md"
          icon="image-multiple-outline"
          onPress={onPickGallery}
        />
      </View>

      <PhotoNotes />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12 },
  photoCard: { height: 300, borderRadius: 20, overflow: 'hidden' },
  photo: { width: '100%', height: '100%' },
  photoFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  statusCard: {},
  // With large text the button goes below the words, which would be left a few letters wide beside it.
  statusRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  statusLabel: { flexGrow: 1, flexShrink: 1, flexBasis: 130 },
  actions: { gap: 8 },
});
