import { focusTarget, isFocusLost } from '@/components/routeFocus';

/** The call that may move the focus: only one element can be the next one. */
let latest = 0;

/** Ends the wait; two or three frames are enough for it. */
const MAX_FRAMES = 30;

/**
 * Focuses the element `find` gives, until it has kept the focus for a frame. The answer to a request comes
 * before React renders what it changes, so the next frame can still find the element missing, disabled or in a
 * view that is about to be replaced, and the focus would be lost. With `onlyIfLost` it waits until the pressed
 * control has gone, and leaves the focus where the user has moved it in the meantime.
 */
export function focusWhenReady(find: () => HTMLElement | null, { onlyIfLost = false } = {}) {
  latest += 1;
  const call = latest;
  const pressed = document.activeElement;
  let moved = false;
  let framesLeft = MAX_FRAMES;
  const look = () => {
    if (call !== latest) return;
    framesLeft -= 1;
    const element = find();
    if (element !== null && !element.matches(':disabled')) {
      const active = document.activeElement;
      if (isFocusLost() || (!moved && !onlyIfLost)) {
        element.focus();
        // A heading is not focusable itself.
        if (document.activeElement !== element) focusTarget(element);
        // After the first focus, only a lost one is moved again.
        moved = true;
      } else if (moved || active !== pressed) {
        return;
      }
    }
    if (framesLeft > 0) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
