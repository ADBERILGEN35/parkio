import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * The unread notification count as a small pill (#686); nothing at zero. The pill is visual: the
 * element it sits on carries the count in its accessibility label.
 */
export function UnreadCountBadge({
  count,
  style,
}: {
  count: number | undefined;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  if (!count) return null;
  return (
    <View testID="unread-count-badge" style={[styles.badge, { backgroundColor: colors.primary }, style]}>
      <AppText variant="labelSm" color={colors.onPrimary} tabular numberOfLines={1}>
        {count > 99 ? '99+' : String(count)}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
