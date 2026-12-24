import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/** Whether TalkBack or VoiceOver runs; false until the system has said so. */
export function useScreenReaderOn(): boolean {
  const [on, setOn] = useState(false);

  useEffect(() => {
    let told = false;
    const tell = (enabled: boolean) => {
      told = true;
      setOn(enabled);
    };
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', tell);
    AccessibilityInfo.isScreenReaderEnabled().then(
      (enabled) => {
        // A change that came meanwhile is newer than this answer.
        if (!told) setOn(enabled);
      },
      () => undefined,
    );
    return () => {
      told = true;
      subscription.remove();
    };
  }, []);

  return on;
}
