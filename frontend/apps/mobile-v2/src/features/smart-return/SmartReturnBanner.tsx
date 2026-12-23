import { Pressable, StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { SmartReturnSettings } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Glass } from '@/components/ui/Glass';
import { IconButton } from '@/components/ui/IconButton';
import { useT } from '@/i18n/LocaleProvider';
import { formatClock } from '@/lib/time';
import { useTheme } from '@/theme/ThemeProvider';

export interface SmartReturnBannerProps {
  settings: SmartReturnSettings;
  onPress: () => void;
  onDismiss: () => void;
}

/**
 * Glass "today" strip over the map (brief §7.20/§12.8): active return plan
 * time + reminder lead; checking state while the return scan runs.
 */
export function SmartReturnBanner({ settings, onPress, onDismiss }: SmartReturnBannerProps) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;

  const checking = settings.todayStatus === 'RETURN_CHECK_IN_PROGRESS';
  const time = settings.todayExpectedReturnAt ? formatClock(settings.todayExpectedReturnAt) : '';
  const title = t('smartReturn.today.title', { time });
  const state = checking
    ? t('smartReturn.today.checking')
    : t('smartReturn.today.lead', { m: settings.reminderLeadMinutes });

  return (
    <Glass radius={16} contentStyle={styles.banner}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${state}`}
        style={styles.row}
      >
        <View style={[styles.iconBubble, { backgroundColor: colors.primaryFixed }]}>
          <MaterialCommunityIcons name="home-clock-outline" size={18} color={colors.primaryInk} />
        </View>
        <View style={styles.labels}>
          <AppText variant="bodySm" numberOfLines={1} style={styles.title}>
            {title}
          </AppText>
          <AppText variant="labelSm" color={colors.onSurfaceVariant} numberOfLines={1}>
            {state}
          </AppText>
        </View>
      </Pressable>
      <IconButton
        icon="close"
        size={30}
        variant="glassless"
        accessibilityLabel={t('common.close')}
        onPress={onDismiss}
      />
    </Glass>
  );
}

export interface SmartReturnOutcomeBannerProps {
  onPress: () => void;
  onDismiss: () => void;
}

/**
 * The return outcome over the map, opened from the return notification (#780): parking around the saved
 * home, ahead of the morning prompt. Dismissing it lets the prompt follow.
 */
export function SmartReturnOutcomeBanner({ onPress, onDismiss }: SmartReturnOutcomeBannerProps) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;

  return (
    <View testID="smart-return-outcome">
      <Glass radius={16} contentStyle={styles.banner}>
        <Pressable
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={`${t('smartReturn.title')}, ${t('smartReturn.outcome.nearHome')}`}
          style={styles.row}
        >
          <View style={[styles.iconBubble, { backgroundColor: colors.primaryFixed }]}>
            <MaterialCommunityIcons name="home-map-marker" size={18} color={colors.primaryInk} />
          </View>
          <View style={styles.labels}>
            <AppText variant="bodySm" numberOfLines={1} style={styles.title}>
              {t('smartReturn.title')}
            </AppText>
            <AppText variant="labelSm" color={colors.onSurfaceVariant} numberOfLines={2}>
              {t('smartReturn.outcome.nearHome')}
            </AppText>
          </View>
        </Pressable>
        <IconButton
          icon="close"
          size={30}
          variant="glassless"
          accessibilityLabel={t('common.close')}
          onPress={onDismiss}
        />
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  // The close button stands beside the row: a screen reader cannot reach a button in a button.
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingRight: 12 },
  row: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 12,
    paddingVertical: 9,
  },
  iconBubble: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  labels: { flex: 1, gap: 1 },
  title: { fontFamily: 'Inter_600SemiBold' },
});
