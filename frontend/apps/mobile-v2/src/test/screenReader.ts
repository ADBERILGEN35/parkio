import { AccessibilityInfo } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';

/** Notes everything that iOS is told to say, whichever call says it; returns what was said so far. */
export function listenOnIos(): () => string[] {
  const said: string[] = [];
  const note = (message: string) => void said.push(message);
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(note);
  jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(note);
  return () => [...said];
}

/** The nearest live region around an element, itself included: what Android reads when it changes. */
export function liveRegionOf(element: ReactTestInstance): ReactTestInstance | null {
  for (let node: ReactTestInstance | null = element; node; node = node.parent) {
    const mode = node.props['accessibilityLiveRegion'] as string | undefined;
    if (mode === 'polite' || mode === 'assertive') return node;
  }
  return null;
}
