import { useState } from 'react';
import { StyleSheet, TextInput, View, type TextInputProps } from 'react-native';
import { AppText } from './AppText';
import { useAnnounceOnIos } from './announce';
import { fonts, radius } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

export interface TextAreaProps extends Omit<TextInputProps, 'style'> {
  label?: string;
  helper?: string;
  maxLength?: number;
  error?: string | null;
  minHeight?: number;
}

/** Eight lines; a longer text scrolls inside, so what stands under the field stays on the screen. */
const MAX_HEIGHT = 8 * 21;

/** Multiline input with the live "n / max" counter from the pen kit. */
export function TextArea({
  label,
  helper,
  maxLength = 1000,
  error,
  minHeight = 108,
  value,
  onFocus,
  onBlur,
  ...rest
}: TextAreaProps) {
  const theme = useTheme();
  const { colors } = theme;
  const [focused, setFocused] = useState(false);
  useAnnounceOnIos(error);
  const length = value?.length ?? 0;
  const borderColor = error ? colors.error : focused ? colors.primary : colors.controlBorder;

  return (
    <View style={styles.container}>
      {label ? (
        <AppText variant="bodySm" color={colors.onSurfaceVariant}>
          {label}
        </AppText>
      ) : null}
      <View
        style={{
          borderColor,
          borderWidth: focused || error ? 2 : 1,
          borderRadius: radius.input,
          backgroundColor: colors.surface,
          padding: focused || error ? 11 : 12,
        }}
      >
        <TextInput
          {...rest}
          value={value}
          multiline
          maxLength={maxLength}
          textAlignVertical="top"
          onFocus={(event) => {
            setFocused(true);
            onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            onBlur?.(event);
          }}
          placeholderTextColor={colors.outline}
          style={{
            minHeight,
            maxHeight: Math.max(minHeight, MAX_HEIGHT),
            fontSize: 15,
            lineHeight: 21,
            color: colors.onSurface,
            fontFamily: fonts.regular,
          }}
          accessibilityLabel={label ?? rest.placeholder}
        />
        <AppText variant="labelSm" tabular color={colors.outline} align="right">
          {length} / {maxLength}
        </AppText>
      </View>
      {error ? (
        <AppText variant="bodySm" color={colors.error} accessibilityLiveRegion="polite" accessibilityRole="alert">
          {error}
        </AppText>
      ) : helper ? (
        <AppText variant="bodySm" color={colors.onSurfaceVariant}>
          {helper}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 6 },
});
