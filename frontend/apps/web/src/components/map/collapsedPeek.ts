import { useEffect, useState } from 'react';
import { remInPx } from '@/lib/remInPx';

/** The peek holds text, so it is as many rem at every text size: 88 px at the normal one. */
export const COLLAPSED_PEEK = 5.5 * remInPx();
/** The least a short window leaves of a taller peek, in px: its height at the normal text size. */
const SHORT_WINDOW_PEEK = 88;
/**
 * The share of the window's height a taller peek may take. On a phone on its side with text at 200 %
 * the full 5.5 rem left no room for the parked car's card above the sheet.
 */
const WINDOW_SHARE = 0.28;

function readPeek(): number {
  if (typeof window === 'undefined') return COLLAPSED_PEEK;
  return Math.min(COLLAPSED_PEEK, Math.max(SHORT_WINDOW_PEEK, Math.round(window.innerHeight * WINDOW_SHARE)));
}

/**
 * Always-visible peek of the bottom sheet (drag handle + summary), in px. The map page anchors its
 * overlays (e.g. the selected-spot preview) just above it with the same number.
 */
export function useCollapsedPeek(): number {
  const [peek, setPeek] = useState(readPeek);
  useEffect(() => {
    const update = () => setPeek(readPeek());
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return peek;
}
