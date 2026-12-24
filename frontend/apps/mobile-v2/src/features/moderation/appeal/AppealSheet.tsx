import { StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Sheet } from '@/components/ui/Sheet';
import { SpokenText } from '@/components/ui/Spoken';
import { TextArea } from '@/components/ui/TextArea';
import { useT } from '@/i18n/LocaleProvider';
import type { FriendlyApiError } from '@/lib/apiErrors';
import { useTheme } from '@/theme/ThemeProvider';
import { MODERATION_NOTE_MAX_LENGTH } from '../caseActions';

export interface AppealSheetProps {
  /** The decision being appealed; the sheet is open while one is set. */
  readonly caseId: string | null;
  readonly note: string;
  readonly onNoteChange: (note: string) => void;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
  readonly submitting: boolean;
  /** Why the last attempt was refused, said in the sheet. */
  readonly error?: FriendlyApiError | null;
  /** The decision cannot be appealed any more (already appealed, or its period ended). */
  readonly closed?: boolean;
}

/**
 * The appeal of one decision, opened from it, so its case is already filled in. The note is
 * optional; moderation-service stores at most {@link MODERATION_NOTE_MAX_LENGTH} characters.
 */
export function AppealSheet({
  caseId,
  note,
  onNoteChange,
  onClose,
  onSubmit,
  submitting,
  error = null,
  closed = false,
}: AppealSheetProps) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;

  return (
    <Sheet
      visible={caseId !== null}
      // A failure is said in the sheet: closed while it is sent, the appeal would look delivered.
      onClose={submitting ? () => undefined : onClose}
      title={t('reports.appeal.title')}
    >
      <AppText variant="bodySm" color={colors.onSurfaceVariant}>
        {t('reports.appeal.body')}
      </AppText>
      <View style={styles.caseField}>
        <AppText variant="labelSm" color={colors.onSurfaceVariant}>
          {t('reports.appeal.caseId')}
        </AppText>
        <AppText variant="bodyMd" testID="appeal-case-id">
          {caseId ?? ''}
        </AppText>
      </View>
      <TextArea
        label={t('spot.report.descriptionLabel')}
        placeholder={t('reports.appeal.placeholder')}
        value={note}
        onChangeText={onNoteChange}
        maxLength={MODERATION_NOTE_MAX_LENGTH}
        minHeight={88}
      />
      {error ? (
        <View style={styles.error}>
          <SpokenText variant="bodySm" color={colors.error} accessibilityRole="alert">
            {error.message}
          </SpokenText>
          {error.traceId ? (
            <AppText variant="labelSm" color={colors.outline} numberOfLines={1}>
              {t('common.error.trace', { id: error.traceId })}
            </AppText>
          ) : null}
        </View>
      ) : null}
      <Button
        label={t('reports.appeal.submit')}
        loading={submitting}
        disabled={caseId === null || closed}
        onPress={onSubmit}
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  caseField: { gap: 2 },
  error: { gap: 2 },
});
