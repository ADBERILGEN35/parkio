import { ActivityIndicator, type StyleProp, type ViewStyle } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { PressableScale } from './PressableScale';
import { MIN_TOUCH_TARGET, shadows } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

export interface IconButtonProps {
  icon: keyof typeof MaterialCommunityIcons.glyphMap;
  onPress?: () => void;
  accessibilityLabel: string;
  size?: number;
  /** `overlay`: on a camera image or photo, light icon on a dark disc whatever the theme. */
  variant?: 'surface' | 'glassless' | 'primary' | 'destructiveGhost' | 'overlay';
  disabled?: boolean;
  /** The last press is still being answered: a waiting sign in place of the icon. */
  busy?: boolean;
  elevated?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** Circular icon button; a smaller one takes presses around it, up to the 44 dp minimum. */
export function IconButton({
  icon,
  onPress,
  accessibilityLabel,
  size = 44,
  variant = 'surface',
  disabled,
  busy,
  elevated,
  style,
}: IconButtonProps) {
  const theme = useTheme();
  const { colors } = theme;
  const palette = {
    surface: { bg: colors.surface, fg: colors.onSurface },
    glassless: { bg: 'transparent', fg: colors.onSurface },
    primary: { bg: colors.primary, fg: colors.onPrimary },
    destructiveGhost: { bg: colors.errorContainer, fg: colors.error },
    overlay: { bg: 'rgba(11,22,38,0.55)', fg: '#FFFFFF' },
  }[variant];

  return (
    <PressableScale
      scaleTo={0.9}
      onPress={onPress}
      disabled={disabled}
      hitSlop={size < MIN_TOUCH_TARGET ? (MIN_TOUCH_TARGET - size) / 2 : undefined}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: Boolean(disabled), busy: Boolean(busy) }}
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: palette.bg,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: disabled ? 0.45 : 1,
        },
        elevated ? shadows.ambientSoft : null,
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={palette.fg} />
      ) : (
        <MaterialCommunityIcons name={icon} size={Math.round(size * 0.5)} color={palette.fg} />
      )}
    </PressableScale>
  );
}
