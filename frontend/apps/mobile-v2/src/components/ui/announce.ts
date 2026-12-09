import { useEffect } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

/**
 * Says a message when it appears or changes. iOS has no live regions, so text that appears under a
 * field is never spoken there; Android reads it through the element's live region instead, and
 * announcing as well would read it twice.
 */
export function useAnnounceOnIos(message: string | null | undefined): void {
  useEffect(() => {
    if (Platform.OS === 'ios' && message) {
      AccessibilityInfo.announceForAccessibility(message);
    }
  }, [message]);
}
