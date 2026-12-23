import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet } from 'react-native';

/**
 * The area of a full-screen form. Android 15+ draws edge to edge and no longer makes the window
 * smaller for the keyboard, so on Android this area ends above it, and the scroll view inside can
 * bring every field into view. On iOS the scroll view does that itself, with
 * `automaticallyAdjustKeyboardInsets`; doing both would move the form twice.
 */
export function KeyboardSpace({ children }: { children: ReactNode }) {
  return (
    <KeyboardAvoidingView
      style={styles.space}
      behavior="height"
      enabled={Platform.OS === 'android'}
      testID="keyboard-space"
    >
      {children}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  space: { flex: 1 },
});
