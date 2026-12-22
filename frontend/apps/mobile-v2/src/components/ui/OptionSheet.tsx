import { useEffect, useRef } from 'react';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from './AppText';
import { PressableScale } from './PressableScale';
import { Sheet } from './Sheet';
import { radius } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

export interface SheetOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  icon?: keyof typeof MaterialCommunityIcons.glyphMap;
  tone?: 'default' | 'danger';
  /** Shown but not selectable; say why in `description`. */
  disabled?: boolean;
}

export interface OptionSheetProps<T extends string> {
  visible: boolean;
  onClose: () => void;
  /**
   * Called once the sheet has gone after it was shown, however it was closed: open the next
   * dialog here, not in `onSelect` (MPROF-21).
   */
  onDismissed?: () => void;
  title: string;
  hint?: string;
  options: SheetOption<T>[];
  selected?: T | null;
  onSelect: (value: T) => void;
}

/**
 * iOS does not present a modal while another one is still being dismissed: a dialog opened in the
 * same tick as the sheet closes may never appear. The sheet fades out in about 300 ms, so on iOS
 * `onDismissed` waits this long; Android presents the next dialog at once.
 */
export const IOS_SHEET_DISMISS_MS = 600;

function useDismissed(visible: boolean, onDismissed: (() => void) | undefined): void {
  const latest = useRef(onDismissed);
  const shown = useRef(visible);
  useEffect(() => {
    latest.current = onDismissed;
  });
  useEffect(() => {
    const hidden = shown.current && !visible;
    shown.current = visible;
    if (!hidden || latest.current === undefined) return undefined;
    if (Platform.OS !== 'ios') {
      latest.current();
      return undefined;
    }
    // Shown again, or gone from the screen, before the time is up: nothing to hand on.
    const timer = setTimeout(() => latest.current?.(), IOS_SHEET_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [visible]);
}

/** Bottom-sheet option list — the select control + verify/report choosers. */
export function OptionSheet<T extends string>({
  visible,
  onClose,
  onDismissed,
  title,
  hint,
  options,
  selected,
  onSelect,
}: OptionSheetProps<T>) {
  const theme = useTheme();
  const { colors } = theme;
  useDismissed(visible, onDismissed);

  return (
    <Sheet visible={visible} onClose={onClose} title={title} scrollable>
      <ScrollView bounces={false} style={hint ? styles.listWithHint : styles.list}>
        <View style={styles.listInner}>
          {hint ? (
            <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.hint}>
              {hint}
            </AppText>
          ) : null}
          {options.map((option) => {
            const isSelected = option.value === selected;
            const danger = option.tone === 'danger';
            const fg = danger ? colors.error : colors.onSurface;
            return (
              <PressableScale
                key={option.value}
                scaleTo={0.98}
                onPress={() => onSelect(option.value)}
                disabled={option.disabled}
                accessibilityRole="button"
                accessibilityLabel={option.label}
                accessibilityHint={option.disabled ? option.description : undefined}
                accessibilityState={{ selected: isSelected, disabled: Boolean(option.disabled) }}
                style={[
                  styles.option,
                  option.disabled ? styles.optionDisabled : null,
                  {
                    backgroundColor: isSelected ? colors.primaryFixed : colors.surfaceContainer1,
                    borderRadius: radius.input + 4,
                  },
                ]}
              >
                {option.icon && (
                  <MaterialCommunityIcons
                    name={option.icon}
                    size={20}
                    color={danger ? colors.error : isSelected ? colors.primaryInk : colors.onSurfaceVariant}
                  />
                )}
                <View style={styles.optionLabels}>
                  <AppText
                    variant="bodyLg"
                    color={isSelected && !danger ? colors.primaryInk : fg}
                    numberOfLines={2}
                  >
                    {option.label}
                  </AppText>
                  {option.description ? (
                    <AppText variant="bodySm" color={colors.onSurfaceVariant} numberOfLines={2}>
                      {option.description}
                    </AppText>
                  ) : null}
                </View>
                {isSelected && (
                  <MaterialCommunityIcons name="check-circle" size={20} color={colors.primaryInk} />
                )}
              </PressableScale>
            );
          })}
        </View>
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  // With large text the hint alone can fill a small screen: it scrolls with the options, without the limit.
  listWithHint: { marginTop: -6 },
  hint: { marginBottom: 4 },
  list: { maxHeight: 440 },
  listInner: { gap: 8, paddingBottom: 4 },
  optionDisabled: { opacity: 0.55 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  optionLabels: { flex: 1, gap: 2 },
});
