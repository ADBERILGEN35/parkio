import type { ReactNode } from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from './AppText';
import { useT } from '@/i18n/LocaleProvider';
import { radius, shadows } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

export interface SheetProps {
  visible: boolean;
  onClose: () => void;
  /**
   * Called once after the sheet has closed: the place to open the next dialog. iOS shows one modal
   * at a time and may refuse to present another while this one is still being dismissed (MPROF-21),
   * so there it waits for the modal's dismissal; Android stacks modal windows, so there it is called
   * as soon as the sheet is hidden.
   */
  onDismissed?: () => void;
  title?: string;
  children: ReactNode;
}

/** How long iOS is given to report the dismissal before `onDismissed` is called anyway. */
const IOS_DISMISS_FALLBACK_MS = 600;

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
 * Calls `onDismissed` once for each time the sheet goes from shown to hidden; returns the handler for
 * the modal's own (iOS) dismissal event.
 */
function useDismissed(visible: boolean, onDismissed: (() => void) | undefined): () => void {
  const latest = useRef(onDismissed);
  // Whether the sheet was hidden and `onDismissed` has not been called for it yet.
  const owed = useRef(false);
  const shown = useRef(visible);
  useEffect(() => {
    latest.current = onDismissed;
  });
  const settle = useCallback(() => {
    if (!owed.current) return;
    owed.current = false;
    latest.current?.();
  }, []);
  useEffect(() => {
    const hidden = shown.current && !visible;
    shown.current = visible;
    owed.current = hidden && latest.current !== undefined;
    if (!owed.current) return undefined;
    if (Platform.OS !== 'ios') {
      settle();
      return undefined;
    }
    // The modal reports its dismissal; the timer covers a platform version that does not.
    const fallback = setTimeout(settle, IOS_DISMISS_FALLBACK_MS);
    return () => clearTimeout(fallback);
  }, [visible, settle]);
  return settle;
}

/**
 * Action bottom sheet. Modal-based.
 *
 * Hit-testing (Android): backdrop and panel are non-overlapping flex siblings.
 * Reanimated wrappers are intentionally avoided on the press path — entering
 * animations on Animated.View have swallowed Pressable onPress inside Modal on
 * physical devices even when UIAutomator reported the buttons as clickable.
 */
export function Sheet({ visible, onClose, onDismissed, title, children }: SheetProps) {
  const theme = useTheme();
  const t = useT();
  const insets = useSafeAreaInsets();
  const instanceId = useId();
  const keyboardShown = useKeyboardShown();
  const dismissed = useDismissed(visible, onDismissed);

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
      onDismiss={dismissed}
    >
      {/*
        A Modal window is not resized for the keyboard, so the panel would stay under it and a
        text field in a sheet would be typed blind: the host shrinks by the keyboard's overlap
        instead, which lifts the panel and its actions above the keyboard.
      */}
      <KeyboardAvoidingView behavior="padding" style={styles.host} testID="sheet-host">
        <View style={styles.backdropSlot} collapsable={false}>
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
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginBottom: 6,
  },
  title: { marginBottom: 4 },
});
