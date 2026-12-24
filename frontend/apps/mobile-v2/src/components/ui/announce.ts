import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, type Text } from 'react-native';

/** Texts that stand below each other as one announcement, with a pause where a line ends. */
export function sentences(...lines: string[]): string {
  return lines.map((line) => (/[.!?…]$/.test(line) ? line : `${line}.`)).join(' ');
}

/**
 * False around a page that stays mounted while another one covers it. Android says nothing from a
 * page that is not on the screen; an announcement on iOS is heard on whatever page is open.
 */
export const PageInFront = createContext(true);

/**
 * True in a page that a link has put in the place of another one on the same route (`onePagePer`): the
 * system moves a screen reader only when a page opens.
 */
export const ReplacesPage = createContext(false);

/**
 * Says a message when it appears or changes. iOS has no live regions, so text that appears under a
 * field is never spoken there; Android reads it through the element's live region instead, and
 * announcing as well would read it twice. It waits for what is being said, so that two messages of
 * one moment are both heard; of a value that changes in place (`queue: false`) the newest counts.
 */
export function useAnnounceOnIos(message: string | null | undefined, queue = true): void {
  const inFront = useContext(PageInFront);
  const saidRef = useRef<string | null>(null);
  useEffect(() => {
    if (!message) {
      saidRef.current = null;
      return;
    }
    // Coming back to the page is no news: only what came up meanwhile is said.
    if (Platform.OS !== 'ios' || !inFront || saidRef.current === message) return;
    saidRef.current = message;
    AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue });
  }, [message, inFront, queue]);
}

/**
 * Whether a line has to be said. One that only comes back, because a sheet or the search stood in
 * its place for a moment, has been said before. For the parent, which stays when the line goes.
 */
export function useNews(line: string | null, covered: boolean): boolean {
  const [stood, setStood] = useState({ line: null as string | null, covered: false, news: true });
  if (covered ? !stood.covered : stood.covered || stood.line !== line) {
    setStood(
      covered
        ? { ...stood, covered }
        : { line, covered, news: !stood.covered || stood.line !== line },
    );
  }
  return stood.news;
}

/**
 * For the title of a page that takes the place of another one without a change of route: a screen
 * reader goes there and reads it, so the title is not announced as well. The title needs `accessible`:
 * Android moves the reader only to what can hold the focus. `asked: false` for a page that came up by
 * itself: it leaves the reader where the person is.
 */
export function useReaderFocus(asked = true) {
  const inFront = useContext(PageInFront);
  const titleRef = useRef<Text>(null);
  const moves = useRef(asked);
  // After every render, until there is a title: a page may have to load it first.
  useEffect(() => {
    if (!moves.current || !titleRef.current) return;
    moves.current = false;
    if (inFront) AccessibilityInfo.sendAccessibilityEvent(titleRef.current, 'focus');
  });
  return titleRef;
}

/** For the title of a page that a link can put in the place of another one (`onePagePer`). */
export function useTitleFocus() {
  const replaces = useContext(ReplacesPage);
  return { ref: useReaderFocus(replaces), accessible: replaces || undefined };
}
