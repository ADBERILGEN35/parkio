import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { isFocusLost } from '@/components/routeFocus';
import { moderationKeys } from '@/data/keys';

/** The lists of the moderation page that a link can name: `/admin/moderation#appeals`. */
export type ModerationSection = 'spot-reviews' | 'cases' | 'appeals';

/** For the heading of a list. The one that the address names takes the focus of the opened page. */
export function useSectionHeading(section: ModerationSection) {
  const { hash } = useLocation();
  return { id: section, 'data-route-focus': hash === `#${section}` ? '' : undefined };
}

/**
 * Scrolls to the list that the address names. The lists above it push it down while they load, so this waits
 * for them, and does nothing when the reader went on to something else meanwhile.
 */
export function useScrollToNamedSection() {
  const { hash, key } = useLocation();
  const queryClient = useQueryClient();
  const reading = useIsFetching({ queryKey: moderationKeys.all });
  const shown = useRef<string | null>(null);
  useEffect(() => {
    // Asked again here: at the first render the lists have not started to load yet.
    if (shown.current === key || queryClient.isFetching({ queryKey: moderationKeys.all }) > 0) return;
    shown.current = key;
    const heading = document.querySelector<HTMLElement>('[data-route-focus]');
    if (heading && (document.activeElement === heading || isFocusLost())) {
      heading.scrollIntoView?.({ block: 'start' });
    }
  }, [hash, key, reading, queryClient]);
}
