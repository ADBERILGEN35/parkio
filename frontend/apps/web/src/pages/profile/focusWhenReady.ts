import { isFocusLost } from '@/components/routeFocus';

/** Ends the wait; one or two frames are enough for it. */
const MAX_FRAMES = 30;

/**
 * Focuses the element `find` gives, once it is on the page and enabled. The answer to a request comes before
 * React renders what it changes, so the next frame can still find the element missing or disabled, and the
 * focus would stay lost. `onlyIfLost` leaves the focus where the user has moved it in the meantime.
 */
export function focusWhenReady(
  find: () => HTMLElement | null,
  { onlyIfLost = false, framesLeft = MAX_FRAMES } = {},
) {
  requestAnimationFrame(() => {
    const element = find();
    if (!element || element.matches(':disabled')) {
      if (framesLeft > 1) focusWhenReady(find, { onlyIfLost, framesLeft: framesLeft - 1 });
    } else if (!onlyIfLost || isFocusLost()) {
      element.focus();
    }
  });
}
