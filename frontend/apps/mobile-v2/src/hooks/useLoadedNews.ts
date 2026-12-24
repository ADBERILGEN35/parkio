import { useContext, useEffect, useRef } from 'react';
import { AccessibilityInfo } from 'react-native';
import { PageInFront } from '@/components/ui/announce';
import { useT } from '@/i18n/LocaleProvider';

/**
 * Says that the content has come after all. Its failure goes without a word, and "Tekrar dene", which
 * may hold the reader, goes with it. No text on the page says it, so Android is told as iOS is.
 */
export function useLoadedNews(
  state: string,
  /** What is on the screen; null while something else is, whose reader this is no news for. */
  shown: string | null,
): void {
  const t = useT();
  const inFront = useContext(PageInFront);
  const failed = useRef<string | null>(null);
  useEffect(() => {
    if (state === 'loading') return;
    if (state === 'ready' && inFront && shown !== null && failed.current === shown) {
      AccessibilityInfo.announceForAccessibilityWithOptions(t('common.loaded'), { queue: true });
    }
    failed.current = state === 'ready' ? null : shown;
  }, [state, shown, inFront, t]);
}
