import { isFocusLost } from '@/components/routeFocus';

/** Ends the wait; two or three frames are enough for it. */
const MAX_FRAMES = 30;

/**
 * Focuses the element `find` gives, until it has kept the focus for a frame. The answer to a request comes
 * before React renders what it changes, so the next frame can still find the element missing, disabled or in a
 * view that is about to be replaced, and the focus would be lost. `onlyIfLost` leaves the focus where the user
 * has moved it in the meantime.
 */
export function focusWhenReady(
  find: () => HTMLElement | null,
  { onlyIfLost = false, framesLeft = MAX_FRAMES } = {},
) {
  requestAnimationFrame(() => {
    const element = find();
    const ready = element !== null && !element.matches(':disabled');
    if (ready && (element === document.activeElement || (onlyIfLost && !isFocusLost()))) return;
    if (ready) element.focus();
    // After the first focus, only a lost one is moved again.
    if (framesLeft > 1) focusWhenReady(find, { onlyIfLost: onlyIfLost || ready, framesLeft: framesLeft - 1 });
  });
}
