import { useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, ZoomIn } from 'react-native-reanimated';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { SpokenText } from '@/components/ui/Spoken';
import { useT } from '@/i18n/LocaleProvider';
import { radius, shadows } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';
import {
  answerErrorMessage,
  formatReturnMinutes,
  initialReturnMinutes,
  isSelectableReturnMinutes,
  stepReturnMinutes,
} from './returnTime';

export interface MorningPromptModalProps {
  visible: boolean;
  /** Saved default return time from settings, "HH:mm" or user-service's "HH:mm:ss" (or 18:00). */
  defaultTime: string;
  submitting?: boolean;
  /** Resolves once the answer is saved. A rejection keeps the prompt open with a Turkish error. */
  onYes: (hours: number, minutes: number) => Promise<unknown> | void;
  onNo: () => Promise<unknown> | void;
  onDismiss: () => void;
}

/**
 * Morning prompt (pen `zQkiP`): "Bugün arabayla mı çıktın?" with an editable
 * expected-return time (15-minute stepper — no native picker dependency).
 *
 * The time follows the saved default until the user changes it, because the map mounts this
 * modal before the settings load (#682). It offers only later-today times, as user-service
 * accepts no other, and a failed answer stays on screen with a Turkish error.
 */
export function MorningPromptModal({
  visible,
  defaultTime,
  submitting,
  onYes,
  onNo,
  onDismiss,
}: MorningPromptModalProps) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  // null = untouched: follow the saved default and the clock.
  const [picked, setPicked] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Closing during a save would hide its failure and mark the prompt done for the day.
  const [answering, setAnswering] = useState(false);
  const dismiss = () => {
    if (!answering && !submitting) onDismiss();
  };
  // A closed prompt forgets its edit and error, so the next one starts fresh.
  const [wasVisible, setWasVisible] = useState(visible);
  if (wasVisible !== visible) {
    setWasVisible(visible);
    if (!visible) {
      setPicked(null);
      setEditing(false);
      setError(null);
    }
  }

  const minutesTotal = picked ?? initialReturnMinutes(defaultTime, new Date());
  const timeLabel = minutesTotal === null ? '--:--' : formatReturnMinutes(minutesTotal);
  const estimated = t('smartReturn.morning.estimated', { time: timeLabel });

  const step = (delta: number) => {
    if (minutesTotal !== null) {
      setPicked(stepReturnMinutes(minutesTotal, delta, new Date()));
    }
  };

  const answer = async (send: () => Promise<unknown> | void) => {
    setError(null);
    setAnswering(true);
    try {
      await send();
    } catch (failure) {
      setError(answerErrorMessage(failure, t));
    } finally {
      setAnswering(false);
    }
  };

  const answerYes = () => {
    const now = new Date();
    if (minutesTotal === null || !isSelectableReturnMinutes(minutesTotal, now)) {
      // The time passed while the prompt was open: move on to the next one ahead.
      setPicked(initialReturnMinutes(null, now));
      setError(t('smartReturn.answer.pastTime'));
      return;
    }
    void answer(() => onYes(Math.floor(minutesTotal / 60), minutesTotal % 60));
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={dismiss}
    >
      <View style={styles.host}>
        <Animated.View entering={FadeIn.duration(180)} style={StyleSheet.absoluteFill}>
          {/* The only way to close the question without an answer. */}
          <Pressable
            style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.scrim }]}
            onPress={dismiss}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          />
        </Animated.View>
        <Animated.View
          entering={ZoomIn.springify().damping(18).stiffness(220)}
          style={[styles.card, { backgroundColor: colors.surface, borderRadius: radius.modal }, shadows.ambientDeep]}
        >
          <View style={[styles.iconBubble, { backgroundColor: colors.primaryFixed }]}>
            <MaterialCommunityIcons name="car-outline" size={24} color={colors.primaryInk} />
          </View>
          <AppText variant="titleLg" align="center" accessibilityRole="header">
            {t('smartReturn.morning.title')}
          </AppText>

          <Pressable
            onPress={() => setEditing((value) => !value)}
            // Drawn 32 dp high.
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`${estimated}, ${t('smartReturn.today.editTime')}`}
            accessibilityState={{ expanded: editing }}
            style={[styles.timeChip, { backgroundColor: colors.surfaceContainer2 }]}
          >
            <MaterialCommunityIcons name="clock-outline" size={15} color={colors.onSurfaceVariant} />
            <AppText variant="bodySm" tabular>
              {estimated}
            </AppText>
            <MaterialCommunityIcons name="pencil-outline" size={14} color={colors.primaryInk} />
          </Pressable>

          {editing && (
            <View style={styles.stepper}>
              <IconButton
                icon="minus"
                size={38}
                variant="surface"
                elevated
                accessibilityLabel={t('smartReturn.stepEarlier', { minutes: 15 })}
                onPress={() => step(-15)}
              />
              <SpokenText variant="countdownLg" tabular onlyChanges>
                {timeLabel}
              </SpokenText>
              <IconButton
                icon="plus"
                size={38}
                variant="surface"
                elevated
                accessibilityLabel={t('smartReturn.stepLater', { minutes: 15 })}
                onPress={() => step(15)}
              />
            </View>
          )}

          {minutesTotal === null ? (
            <SpokenText variant="bodySm" align="center" color={colors.onSurfaceVariant}>
              {t('smartReturn.answer.noTimeLeft')}
            </SpokenText>
          ) : null}
          {error ? (
            <SpokenText variant="bodySm" align="center" color={colors.error} accessibilityRole="alert">
              {error}
            </SpokenText>
          ) : null}

          <View style={styles.actions}>
            <Button
              label={t('smartReturn.morning.yes')}
              onPress={answerYes}
              loading={submitting}
              disabled={minutesTotal === null}
            />
            <Button
              label={t('smartReturn.morning.no')}
              variant="ghost"
              onPress={() => void answer(onNo)}
              disabled={submitting}
            />
          </View>
          <AppText variant="labelSm" align="center" color={colors.onSurfaceVariant}>
            {t('smartReturn.morning.privacy')}
          </AppText>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { width: '100%', maxWidth: 400, padding: 24, gap: 12, alignItems: 'center' },
  iconBubble: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 18 },
  actions: { alignSelf: 'stretch', gap: 4, marginTop: 4 },
});
