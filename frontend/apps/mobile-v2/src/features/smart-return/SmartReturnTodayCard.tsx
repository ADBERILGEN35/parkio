import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { SmartReturnSettings } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { IconButton } from '@/components/ui/IconButton';
import { SpokenText } from '@/components/ui/Spoken';
import { useT } from '@/i18n/LocaleProvider';
import { formatClock } from '@/lib/time';
import { useTheme } from '@/theme/ThemeProvider';
import {
  RETURN_STEP_MINUTES,
  answerErrorMessage,
  formatReturnMinutes,
  initialReturnMinutes,
  isSelectableReturnMinutes,
  stepReturnMinutes,
} from './returnTime';
import { todayCheckText } from './todayCheck';
import { todayAt, useSmartReturnMutations } from './useSmartReturn';

/**
 * Today's Smart Return on its own screen (#682), as on web: plan today's return, change
 * its time, answer "not by car", or cancel. The SMART_RETURN_PROMPT push opens this screen,
 * so it is also where a user who missed or dismissed the morning prompt answers it.
 */
export function SmartReturnTodayCard({ settings }: { settings: SmartReturnSettings }) {
  const t = useT();
  const { colors } = useTheme();
  const { leftByCar, notByCar, updateTime, cancelToday } = useSmartReturnMutations();
  const [picking, setPicking] = useState(false);
  // null = untouched: start from today's plan or the saved default.
  const [picked, setPicked] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The button that was pressed goes with the old state of the card: the new state is said. The page
  // hears of it a moment after the answer, and until then the old state must not be read out.
  const [answer, setAnswer] = useState<SmartReturnSettings | null>(null);
  const answered =
    answer !== null &&
    answer.todayStatus === settings.todayStatus &&
    answer.todayExpectedReturnAt === settings.todayExpectedReturnAt;

  const active =
    (settings.todayStatus === 'LEFT_BY_CAR' || settings.todayStatus === 'RETURN_CHECK_IN_PROGRESS') &&
    settings.todayExpectedReturnAt !== null;
  const busy = leftByCar.isPending || notByCar.isPending || updateTime.isPending || cancelToday.isPending;
  const startFrom =
    active && settings.todayExpectedReturnAt
      ? formatClock(settings.todayExpectedReturnAt)
      : settings.defaultReturnTime;
  const minutes = picked ?? initialReturnMinutes(startFrom, new Date());

  const run = async (send: () => Promise<SmartReturnSettings>, onSaved?: () => void) => {
    setError(null);
    try {
      setAnswer(await send());
      onSaved?.();
    } catch (failure) {
      setError(answerErrorMessage(failure, t));
    }
  };

  const openPicker = () => {
    setPicked(null);
    setError(null);
    setPicking(true);
  };

  const closePicker = () => {
    setPicking(false);
    setPicked(null);
  };

  const saveTime = () => {
    const now = new Date();
    if (minutes === null || !isSelectableReturnMinutes(minutes, now)) {
      setPicked(initialReturnMinutes(null, now));
      setError(t('smartReturn.answer.pastTime'));
      return;
    }
    const expectedReturnAt = todayAt(Math.floor(minutes / 60), minutes % 60);
    // Changing an active plan uses the return-time call; a new plan answers "left by car".
    const mutation = active ? updateTime : leftByCar;
    void run(() => mutation.mutateAsync(expectedReturnAt), closePicker);
  };

  const step = (delta: number) => {
    if (minutes !== null) {
      setPicked(stepReturnMinutes(minutes, delta, new Date()));
    }
  };

  return (
    <Card>
      <View style={styles.card} testID="smart-return-today">
        <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
          {t('smartReturn.today.heading')}
        </AppText>

        {picking ? (
          <View style={styles.section}>
            <View style={styles.timeRow}>
              <IconButton
                icon="minus"
                size={38}
                variant="surface"
                elevated
                accessibilityLabel={t('smartReturn.stepEarlier', { minutes: RETURN_STEP_MINUTES })}
                onPress={() => step(-RETURN_STEP_MINUTES)}
              />
              <SpokenText variant="countdownLg" tabular onlyChanges>
                {minutes === null ? '--:--' : formatReturnMinutes(minutes)}
              </SpokenText>
              <IconButton
                icon="plus"
                size={38}
                variant="surface"
                elevated
                accessibilityLabel={t('smartReturn.stepLater', { minutes: RETURN_STEP_MINUTES })}
                onPress={() => step(RETURN_STEP_MINUTES)}
              />
            </View>
            {minutes === null ? (
              <SpokenText variant="bodySm" color={colors.onSurfaceVariant}>
                {t('smartReturn.answer.noTimeLeft')}
              </SpokenText>
            ) : null}
            <View style={styles.actions}>
              <Button
                label={t('smartReturn.today.saveTime')}
                size="sm"
                block={false}
                loading={busy}
                disabled={busy || minutes === null}
                onPress={saveTime}
              />
              <Button
                label={t('common.cancel')}
                variant="ghost"
                size="sm"
                block={false}
                disabled={busy}
                onPress={closePicker}
              />
            </View>
          </View>
        ) : active && settings.todayExpectedReturnAt ? (
          <View style={styles.section}>
            <SpokenText variant="titleMd" tabular spoken={answered}>
              {t('smartReturn.today.title', { time: formatClock(settings.todayExpectedReturnAt) })}
            </SpokenText>
            <AppText variant="bodySm" color={colors.onSurfaceVariant}>
              {todayCheckText(settings, t)}
            </AppText>
            <View style={styles.actions}>
              <Button
                label={t('smartReturn.today.editTime')}
                variant="tonal"
                size="sm"
                block={false}
                disabled={busy}
                onPress={openPicker}
              />
              <Button
                label={t('smartReturn.today.cancel')}
                variant="ghost"
                size="sm"
                block={false}
                disabled={busy}
                onPress={() => void run(() => cancelToday.mutateAsync())}
              />
            </View>
          </View>
        ) : settings.todayStatus === 'NOT_BY_CAR' ? (
          <View style={styles.section}>
            <SpokenText variant="bodyMd" spoken={answered}>
              {t('smartReturn.today.notByCarNote')}
            </SpokenText>
            <View style={styles.actions}>
              <Button
                label={t('smartReturn.today.drivingAfterAll')}
                variant="tonal"
                size="sm"
                block={false}
                disabled={busy}
                onPress={openPicker}
              />
            </View>
          </View>
        ) : (
          <View style={styles.section}>
            {settings.todayStatus === 'CANCELLED' ? (
              <SpokenText variant="bodySm" color={colors.onSurfaceVariant} spoken={answered}>
                {t('smartReturn.today.cancelledNote')}
              </SpokenText>
            ) : null}
            <AppText variant="titleMd">{t('smartReturn.today.question')}</AppText>
            <View style={styles.actions}>
              <Button
                label={t('smartReturn.today.plan')}
                size="sm"
                block={false}
                disabled={busy}
                onPress={openPicker}
              />
              <Button
                label={t('smartReturn.today.notByCar')}
                variant="ghost"
                size="sm"
                block={false}
                disabled={busy}
                onPress={() => void run(() => notByCar.mutateAsync())}
              />
            </View>
          </View>
        )}

        {error ? (
          <SpokenText variant="bodySm" color={colors.error} accessibilityRole="alert">
            {error}
          </SpokenText>
        ) : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: 12 },
  section: { gap: 10 },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
});
