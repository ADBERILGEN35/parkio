/** Where holding Enter means something: it writes lines, and keeps the map zooming. */
const GOES_ON = 'textarea, [data-hold-enter]';

/**
 * Lets one press of Enter do one thing, however long the key is held. A browser presses the focused control about
 * 30 times a second meanwhile, and by then that can be the next one, which nobody has chosen to press.
 * Enter goes on only where it was pressed, and only where holding it means something.
 *
 * Space needs no such care: it presses when it is released.
 */
export function pressEnterOnce() {
  let pressed: EventTarget | null = null;
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter') return;
      const { target } = event;
      if (!event.repeat) {
        pressed = target;
        return;
      }
      if (target === pressed && target instanceof Element && target.matches(GOES_ON)) return;
      event.preventDefault();
      // Not only that: some controls act on the key itself, such as the drop zone of the photo.
      event.stopPropagation();
    },
    { capture: true },
  );
}
