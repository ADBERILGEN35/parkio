import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';

/**
 * The way of the keyboard into the card of a chosen place and back, the same on every page with a map.
 * A place chosen with the keyboard or by a screen reader moves the focus to its card; Escape, or such a
 * press of the card's close button, takes it back to the marker or the row the place was chosen with.
 */
export function usePreviewFocus({
  cardKey,
  onClose,
  fallback,
}: {
  /** The place whose card is open; null without one. */
  cardKey: string | null;
  /** Clears the selection, which takes the card away. */
  onClose: () => void;
  /** Where the focus goes when that marker or row is out of reach, such as the list in a collapsed sheet. */
  fallback: (page: HTMLElement) => HTMLElement | null | undefined;
}) {
  const pageRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  // The control the current click came from, when it was pressed with the keyboard or by a screen
  // reader (such a click has no `detail`), and the one the open preview was chosen with.
  const keyboardPressRef = useRef<HTMLElement | null>(null);
  const previewTriggerRef = useRef<HTMLElement | null>(null);
  const [previewFocusRequest, setPreviewFocusRequest] = useState(0);
  const rememberKeyboardPress = useCallback((event: MouseEvent) => {
    keyboardPressRef.current =
      event.detail === 0 ? (event.target as Element).closest<HTMLElement>('button, a') : null;
  }, []);
  /** A place chosen with the keyboard: its preview is next, not every marker or result after it. */
  const moveFocusToPreview = useCallback(() => {
    previewTriggerRef.current = keyboardPressRef.current;
    if (keyboardPressRef.current) setPreviewFocusRequest((request) => request + 1);
  }, []);
  useLayoutEffect(() => {
    const card = previewFocusRequest > 0 && previewRef.current?.querySelector<HTMLElement>('[role="group"]');
    if (!card) return;
    card.tabIndex = -1;
    card.focus({ preventScroll: true });
  }, [previewFocusRequest]);
  /** Closes the preview. A keyboard focus inside it goes back to where the place was chosen, or to the fallback. */
  const closePreview = useCallback(
    (byKeyboard = keyboardPressRef.current !== null) => {
      if (byKeyboard && previewRef.current?.contains(document.activeElement)) {
        const trigger = previewTriggerRef.current;
        const reachable = trigger?.isConnected && !trigger.closest('[inert]');
        const target = reachable ? trigger : pageRef.current && fallback(pageRef.current);
        target?.focus({ preventScroll: true });
      }
      onClose();
    },
    [fallback, onClose],
  );
  useEffect(() => {
    if (cardKey === null) return;
    // On the window, after every other handler: an Escape that closed a menu or a dialog is used up.
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as Element;
      if (event.key !== 'Escape' || event.defaultPrevented || !previewRef.current) return;
      if (target !== document.body && !pageRef.current?.contains(target)) return;
      if (target.closest('input, textarea, select, [role="dialog"], [role="alertdialog"]')) return;
      closePreview(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cardKey, closePreview]);

  return { pageRef, previewRef, rememberKeyboardPress, moveFocusToPreview, closePreview };
}
