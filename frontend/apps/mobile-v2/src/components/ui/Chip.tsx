import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from './AppText';
import { PressableScale } from './PressableScale';
import { radius } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

export interface ChipProps {
  label: string;
  icon?: keyof typeof MaterialCommunityIcons.glyphMap;
  /** Selectable chips flip to the primary-fixed selected style. */
  selected?: boolean;
  onPress?: () => void;
  disabled?: boolean;
  size?: 'md' | 'sm';
  /** Label line clamp — raise for long municipal source labels. */
  numberOfLines?: number;
  /** Spoken label when the visible one is a symbol, such as "+1". Defaults to `label`. */
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Room around a chip that can be chosen: it is drawn 28 or 32 dp high and takes presses on 44. Rows
 * of chips are 8 dp apart, so more would take the presses of the row above.
 */
const PRESSABLE_HEIGHT = { sm: 28, md: 32 };
const TOUCH_ROOM = {
  sm: { top: 8, bottom: 8, left: 4, right: 4 },
  md: { top: 6, bottom: 6, left: 4, right: 4 },
};

/**
 * Attribute / filter chip: pill on surface-container-1; selected =
 * primary-fixed fill + primary ink (FILL-1 feel per the pen kit).
 */
export function Chip({
  label,
  icon,
  selected,
  onPress,
  disabled,
  size = 'md',
  numberOfLines = 1,
  accessibilityLabel,
  style,
}: ChipProps) {
  const theme = useTheme();
  const { colors } = theme;
  const fg = selected
    ? theme.mode === 'dark'
      ? colors.primaryFixedDim
      : colors.primary
    : colors.onSurfaceVariant;
  const bg = selected ? colors.primaryFixed : colors.surfaceContainer1;

  const content = (
    <View
      style={[
        styles.inner,
        {
          paddingHorizontal: size === 'sm' ? 10 : 12,
          paddingVertical: size === 'sm' ? 5 : 7,
          minHeight: onPress ? PRESSABLE_HEIGHT[size] : undefined,
          backgroundColor: bg,
          borderRadius: radius.pill,
          opacity: disabled ? 0.45 : 1,
        },
      ]}
    >
      {icon && <MaterialCommunityIcons name={icon} size={size === 'sm' ? 13 : 15} color={fg} />}
      <AppText
        variant={size === 'sm' ? 'labelSm' : 'bodySm'}
        color={fg}
        numberOfLines={numberOfLines}
        style={styles.label}
      >
        {label}
      </AppText>
    </View>
  );

  if (!onPress) {
    return accessibilityLabel ? (
      <View style={style} accessible accessibilityLabel={accessibilityLabel}>
        {content}
      </View>
    ) : (
      <View style={style}>{content}</View>
    );
  }

  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      hitSlop={TOUCH_ROOM[size]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: Boolean(selected), disabled: Boolean(disabled) }}
      style={style}
    >
      {content}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  inner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    alignSelf: 'flex-start',
  },
  // A label wider than its row takes the next line instead of running out of the chip.
  label: { flexShrink: 1 },
});
