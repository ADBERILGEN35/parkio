import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet } from 'react-native';
import { useKeyboardShown } from './useKeyboardShown';

export interface KeyboardSpaceProps {
  children: ReactNode;
  /** Make the room on iOS too: the area has no scroll view with `automaticallyAdjustKeyboardInsets`. */
  ios?: boolean;
  testID?: string;
}

/**
 * The area of a full-screen form. Android 15+ draws edge to edge and no longer makes the window
 * smaller for the keyboard, so on Android this area ends above it, and the scroll view inside can
 * bring every field into view. On iOS the scroll view does that itself, with
 * `automaticallyAdjustKeyboardInsets`; doing both would move the form twice.
 *
 * On Android it counts only while the keyboard is up: the hide event names the window's height
 * without the system bars, which would leave a strip of their height under the form.
 */
export function KeyboardSpace({ children, ios = false, testID = 'keyboard-space' }: KeyboardSpaceProps) {
  const keyboardShown = useKeyboardShown();
  return (
    <KeyboardAvoidingView
      style={styles.space}
      behavior="padding"
      enabled={Platform.OS === 'ios' ? ios : keyboardShown}
      testID={testID}
    >
      {children}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  space: { flex: 1 },
});
