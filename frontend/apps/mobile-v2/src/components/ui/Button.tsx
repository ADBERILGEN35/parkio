import type { ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from './AppText';
import { PressableScale } from './PressableScale';
import { MIN_TOUCH_TARGET, radius } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

export type ButtonVariant = 'primary' | 'tonal' | 'ghost' | 'destructive';
export type ButtonSize = 'lg' | 'md' | 'sm';

export interface ButtonProps {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: keyof typeof MaterialCommunityIcons.glyphMap;
  disabled?: boolean;
  loading?: boolean;
  /** Stretch to the container width (default true for lg). */
  block?: boolean;
  /** Lets a long label take more lines, and the button grow with it, when the text is large. */
  wrapLabel?: boolean;
  /** Screen-reader name when the visible label alone is ambiguous; defaults to `label`. */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}

const HEIGHTS: Record<ButtonSize, number> = { lg: 52, md: 44, sm: 36 };

/** Pill buttons per the pen component sheet: primary / tonal / ghost / destructive. */
export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'lg',
  icon,
  disabled,
  loading,
  block,
  wrapLabel,
  accessibilityLabel,
  accessibilityHint,
  testID,
  style,
}: ButtonProps) {
  const theme = useTheme();
  const { colors } = theme;

  const palette = {
    primary: { bg: colors.primary, fg: colors.onPrimary },
    tonal: { bg: colors.primaryFixed, fg: theme.mode === 'dark' ? colors.primaryFixedDim : colors.primary },
    ghost: { bg: 'transparent', fg: theme.mode === 'dark' ? colors.primaryFixedDim : colors.primary },
    destructive: { bg: colors.error, fg: theme.mode === 'dark' ? '#3A0E0C' : '#FFFFFF' },
  }[variant];

  const height = HEIGHTS[size];
  const slop = Math.max(0, (MIN_TOUCH_TARGET - height) / 2);
  const isBlock = block ?? size === 'lg';
  const inactive = disabled || loading;

  return (
    <PressableScale
      onPress={onPress}
      disabled={inactive}
      hitSlop={{ top: slop, bottom: slop }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: Boolean(inactive), busy: Boolean(loading) }}
      testID={testID}
      style={[
        styles.base,
        {
          ...(wrapLabel ? { minHeight: height, paddingVertical: 8 } : { height }),
          borderRadius: radius.pill,
          backgroundColor: palette.bg,
          opacity: disabled ? 0.45 : 1,
          alignSelf: isBlock ? 'stretch' : 'flex-start',
          paddingHorizontal: size === 'sm' ? 14 : 22,
        },
        style,
      ]}
    >
      <View style={styles.content}>
        {loading ? (
          <ActivityIndicator size="small" color={palette.fg} />
        ) : (
          icon && (
            <MaterialCommunityIcons name={icon} size={size === 'sm' ? 16 : 19} color={palette.fg} />
          )
        )}
        <AppText
          variant={size === 'sm' ? 'bodySm' : 'titleMd'}
          color={palette.fg}
          numberOfLines={wrapLabel ? undefined : 1}
          align={wrapLabel ? 'center' : undefined}
          style={styles.label}
        >
          {label}
        </AppText>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: { justifyContent: 'center' },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  label: { flexShrink: 1 },
});
