import type { ReactNode } from 'react';
import { useEffect, useId, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from './AppText';
import { useT } from '@/i18n/LocaleProvider';
import { radius, shadows } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

export interface SheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  /** The content has a scroll view that takes less room when the screen is too short for all of it. */
  scrollable?: boolean;
  children: ReactNode;
}

/** What stays of the backdrop above a full `scrollable` sheet, to close it with a tap. */
const MIN_BACKDROP = 44;

/** Live mount counter for diagnostic builds (no PII). */
let sheetMountCount = 0;

/** Diagnostics for development builds only: release builds wrote them to logcat on every sheet. */
function debugLog(message: string): void {
  if (__DEV__) {
    console.info(message);
  }
}

/** Whether the keyboard is up; a sheet opened from a focused field mounts with it already shown. */
function useKeyboardShown(): boolean {
  const [shown, setShown] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    // iOS announces the keyboard before it moves; Android only after.
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const show = Keyboard.addListener(showEvent, () => setShown(true));
    const hide = Keyboard.addListener(hideEvent, () => setShown(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return shown;
}

/**
 * Action bottom sheet. Modal-based.
 *
 * Hit-testing (Android): backdrop and panel are non-overlapping flex siblings.
 * Reanimated wrappers are intentionally avoided on the press path — entering
 * animations on Animated.View have swallowed Pressable onPress inside Modal on
 * physical devices even when UIAutomator reported the buttons as clickable.
 */
export function Sheet({ visible, onClose, title, scrollable = false, children }: SheetProps) {
  const theme = useTheme();
  const t = useT();
  const insets = useSafeAreaInsets();
  const instanceId = useId();
  const keyboardShown = useKeyboardShown();

  useEffect(() => {
    sheetMountCount += 1;
    debugLog(`[ShareSheet] Sheet mounted id=${instanceId} count=${sheetMountCount} visible=${visible}`);
    return () => {
      sheetMountCount = Math.max(0, sheetMountCount - 1);
      debugLog(`[ShareSheet] Sheet unmounted id=${instanceId} count=${sheetMountCount}`);
    };
  }, [instanceId]);

  useEffect(() => {
    if (visible) {
      debugLog(`[ShareSheet] Sheet visible=true id=${instanceId} mounts=${sheetMountCount}`);
    }
  }, [visible, instanceId]);

  const handleBackdropPress = () => {
    debugLog('[ShareSheet] backdrop press');
    debugLog('[ShareSheet] close requested');
    onClose();
  };

  const handleRequestClose = () => {
    debugLog('[ShareSheet] close requested');
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={handleRequestClose}
    >
      {/*
        A Modal window is not resized for the keyboard, so the panel would stay under it and a
        text field in a sheet would be typed blind: the host shrinks by the keyboard's overlap
        instead, which lifts the panel and its actions above the keyboard.
      */}
      <KeyboardAvoidingView behavior="padding" style={styles.host} testID="sheet-host">
        <View
          testID="sheet-backdrop-slot"
          style={[styles.backdropSlot, scrollable ? { minHeight: insets.top + MIN_BACKDROP } : null]}
          collapsable={false}
        >
          <Pressable
            testID="sheet-backdrop"
            style={[styles.backdrop, { backgroundColor: theme.colors.scrim }]}
            onPress={handleBackdropPress}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          />
        </View>
        <View
          testID="sheet-panel"
          collapsable={false}
          style={[
            styles.sheet,
            scrollable ? styles.shrinking : null,
            shadows.ambientDeep,
            {
              backgroundColor: theme.colors.surface,
              // Above the keyboard the home indicator / gesture bar inset is not there: no gap.
              paddingBottom: (keyboardShown ? 0 : insets.bottom) + 16,
              elevation: 16,
            },
          ]}
        >
          <View style={[styles.handle, { backgroundColor: theme.colors.outlineVariant }]} />
          {title ? (
            <AppText variant="titleLg" style={styles.title}>
              {title}
            </AppText>
          ) : null}
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },
  backdropSlot: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
  },
  sheet: {
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    paddingHorizontal: 20,
    paddingTop: 10,
    gap: 12,
  },
  shrinking: { flexShrink: 1 },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginBottom: 6,
  },
  title: { marginBottom: 4 },
});
