import { StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ParkingSessionResponse } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { IconButton } from '@/components/ui/IconButton';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { useTheme } from '@/theme/ThemeProvider';
import {
  formatTerminalSessionDuration,
  formatTerminalSessionStarted,
  isTerminalParkingSessionStatus,
} from './parkingHistoryModel';
import { isValidParkingDestination } from './parkingLocationLinks';

export interface ParkingSessionHistoryRowProps {
  session: ParkingSessionResponse;
  deleteDisabled: boolean;
  deleting: boolean;
  onDeletePress: (sessionId: string) => void;
  /** Where the car was: in the maps app, or in a share sheet. */
  onOpenPlace: (session: ParkingSessionResponse) => void;
  onSharePlace: (session: ParkingSessionResponse) => void;
}

const SOURCE_LABEL_KEYS: Record<string, TranslationKey | undefined> = {
  MANUAL: 'parkingSession.history.source.manual',
  COMMUNITY: 'parkingSession.history.source.community',
  FACILITY: 'parkingSession.history.source.facility',
  CURB: 'parkingSession.history.source.curb',
  AUTO: 'parkingSession.history.source.auto',
};

/** Terminal history row — opens and shares the place, but never shows coordinates or session UUID. */
export function ParkingSessionHistoryRow({
  session,
  deleteDisabled,
  deleting,
  onDeletePress,
  onOpenPlace,
  onSharePlace,
}: ParkingSessionHistoryRowProps) {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const { colors } = theme;

  if (!isTerminalParkingSessionStatus(session.status)) {
    return null;
  }

  const statusLabel =
    session.status === 'COMPLETED'
      ? t('parkingSession.history.status.completed')
      : t('parkingSession.history.status.cancelled');
  // How a session ended says something only for a completed one; a cancelled one says "cancelled".
  const completionLabel =
    session.status !== 'COMPLETED'
      ? null
      : session.completionType === 'AUTO'
        ? t('parkingSession.history.completion.auto')
        : session.completionType === 'MANUAL'
          ? t('parkingSession.history.completion.manual')
          : null;
  const startedLabel = formatTerminalSessionStarted(session.startedAt, locale);
  const durationLabel = formatTerminalSessionDuration(session.startedAt, session.endedAt, locale);
  const sourceKey = SOURCE_LABEL_KEYS[session.parkingSource as string];
  // A source added on the server later is left out rather than called "manual".
  const sourceLabel = sourceKey ? t(sourceKey) : null;

  const a11yParts = [statusLabel, completionLabel, startedLabel, durationLabel, sourceLabel].filter(
    Boolean,
  );
  const accessibilityLabel = a11yParts.join(', ');
  // The same two words stand in every row: a screen reader also hears whose they are.
  const placeAction = (key: TranslationKey, onPress: (session: ParkingSessionResponse) => void) => (
    <Button
      label={t(key)}
      accessibilityLabel={[t(key), startedLabel].filter(Boolean).join(', ')}
      variant="tonal"
      size="sm"
      wrapLabel
      disabled={deleting}
      onPress={() => onPress(session)}
    />
  );

  return (
    <View
      style={[styles.row, { backgroundColor: colors.surface }]}
      accessibilityRole="summary"
      accessibilityLabel={accessibilityLabel}
      testID={`parking-history-row-${session.status}`}
    >
      <View style={[styles.iconBubble, { backgroundColor: colors.surfaceContainer1 }]}>
        <MaterialCommunityIcons
          name={session.status === 'COMPLETED' ? 'check-circle-outline' : 'close-circle-outline'}
          size={18}
          color={session.status === 'COMPLETED' ? colors.primaryInk : colors.tertiary}
          accessible={false}
        />
      </View>
      <View style={styles.labels}>
        <View style={styles.titleRow}>
          <AppText variant="bodyMd" numberOfLines={1} style={styles.flex}>
            {startedLabel || t('parkingSession.history.unknownDate')}
          </AppText>
          <Chip label={statusLabel} size="sm" selected={session.status === 'COMPLETED'} />
        </View>
        <AppText variant="labelSm" color={colors.onSurfaceVariant} numberOfLines={1}>
          {[durationLabel, sourceLabel, completionLabel].filter(Boolean).join(' · ')}
        </AppText>
        {isValidParkingDestination(session.latitude, session.longitude) ? (
          <View style={styles.placeActions}>
            {placeAction('parkingSession.history.openPlace', onOpenPlace)}
            {placeAction('parkingSession.history.sharePlace', onSharePlace)}
          </View>
        ) : null}
      </View>
      <IconButton
        icon="trash-can-outline"
        size={40}
        variant="destructiveGhost"
        disabled={deleteDisabled || deleting}
        accessibilityLabel={t('parkingSession.history.delete.a11y', { status: statusLabel })}
        onPress={() => onDeletePress(session.id)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    minHeight: 64,
  },
  iconBubble: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  labels: { flex: 1, gap: 2 },
  placeActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  flex: { flex: 1 },
});