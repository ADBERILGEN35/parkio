import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { focusIsLost } from '@/lib/focusIsLost';

/** The card in `box` takes the focus. */
function focusCard(box: HTMLElement) {
  const card = box.querySelector<HTMLElement>('[role="group"]');
  if (!card) return;
  card.tabIndex = -1;
  card.focus({ preventScroll: true });
}

/**
 * The way of the keyboard into the card of a chosen place and back, the same on every page with a map.
 * A place chosen with the keyboard or by a screen reader moves the focus to its card; Escape, or such a
 * press of the card's close button, takes it back to the marker or the row the place was chosen with.
 * So does a card that goes by itself, such as when its spot was taken, with the focus in it, but not into a
 * text field: a phone would open its keyboard over the page, which nobody asked for. A card that has to
 * wait for an answer takes the focus when it comes, unless the user has gone on by then.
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
  const pressedAwayRef = useRef(false);
  // The control the current click came from, when it was pressed with the keyboard or by a screen
  // reader (such a click has no `detail`), and the one the open preview was chosen with.
  const keyboardPressRef = useRef<HTMLElement | null>(null);
  const previewTriggerRef = useRef<HTMLElement | null>(null);
  /** The control with the focus, and its text, when a place was chosen whose card waits for an answer. */
  const awaitingCardRef = useRef<{ control: HTMLInputElement; text: string } | null>(null);
  const [previewFocusRequest, setPreviewFocusRequest] = useState(0);
  const rememberKeyboardPress = useCallback((event: MouseEvent) => {
    keyboardPressRef.current =
      event.detail === 0 ? (event.target as Element).closest<HTMLElement>('button, a') : null;
  }, []);
  /**
   * A place chosen with the keyboard: its preview is next, not every marker or result after it. `wayBack`: where the
   * focus returns to, when it is not the pressed control; null for the fallback. `always`: not only after a press of
   * the keyboard.
   */
  const moveFocusToPreview = useCallback((wayBack = keyboardPressRef.current, always = false) => {
    previewTriggerRef.current = wayBack;
    if (always || keyboardPressRef.current) setPreviewFocusRequest((request) => request + 1);
  }, []);
  useLayoutEffect(() => {
    if (previewFocusRequest === 0) return;
    const control = document.activeElement as HTMLInputElement;
    if (previewRef.current) focusCard(previewRef.current);
    else awaitingCardRef.current = { control, text: control.value };
  }, [previewFocusRequest]);
  /** Back to where the place was chosen, or to the fallback. */
  const leavePreview = useCallback((byItself = false) => {
    const trigger = previewTriggerRef.current;
    const reachable =
      trigger?.isConnected && !trigger.closest('[inert]') && !(byItself && trigger instanceof HTMLInputElement);
    const target = reachable ? trigger : pageRef.current && fallback(pageRef.current);
    target?.focus({ preventScroll: true });
  }, [fallback]);
  /** Closes the preview, and takes a keyboard focus inside it along. */
  const closePreview = useCallback(
    (byKeyboard = keyboardPressRef.current !== null) => {
      if (byKeyboard && previewRef.current?.contains(document.activeElement)) leavePreview();
      pressedAwayRef.current = true;
      onClose();
    },
    [leavePreview, onClose],
  );
  /** The ref of the box that comes and goes with the card. */
  const attachPreview = useCallback(
    (box: HTMLDivElement) => {
      previewRef.current = box;
      pressedAwayRef.current = false;
      const awaiting = awaitingCardRef.current;
      awaitingCardRef.current = null;
      if (awaiting?.control === document.activeElement && awaiting.control.value === awaiting.text) focusCard(box);
      return () => {
        previewRef.current = null;
        const goesAlong = !pressedAwayRef.current && box.contains(document.activeElement);
        // Once the card is gone, and unless something else has taken the focus by then.
        if (goesAlong) queueMicrotask(() => focusIsLost() && leavePreview(true));
      };
    },
    [leavePreview],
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

  return { pageRef, previewRef, attachPreview, rememberKeyboardPress, moveFocusToPreview, closePreview };
}
