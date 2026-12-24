/** A choice card is a label around its box. */
const CONTROL = 'a, button, [role="button"], label, summary';

/** What browsers take for a double click. */
const DOUBLE_CLICK_MS = 500;
const SAME_PLACE_PX = 30;

const controlOf = (element: Element | null) => element?.closest(CONTROL) ?? null;

/**
 * Lets a double click or a double tap press one control. Its second half finds another one when the first half has
 * opened a question or closed a card, and nobody has read that one yet: it can be the "yes" of the question, or the
 * button that starts the next parking record.
 *
 * On the same control both halves count, as on the map's zoom buttons.
 */
export function doubleClickOneControl() {
  let finger = false;
  let first: { control: Element | null; at: number; x: number; y: number } | undefined;

  const onPress = (event: MouseEvent) => {
    const { clientX: x, clientY: y, timeStamp: at, detail } = event;
    // Not counted: no press of a pointer, but the keyboard's or a script's.
    if (!detail) return;
    const control = controlOf(event.target as Element);
    if (
      first &&
      control &&
      control !== first.control &&
      // Not every browser counts the taps of a finger: the second one is a first one again then.
      (finger || detail > 1) &&
      at - first.at < DOUBLE_CLICK_MS &&
      Math.hypot(x - first.x, y - first.y) < SAME_PLACE_PX &&
      // Where nothing has changed, this one lies beside the first and is meant.
      controlOf(document.elementFromPoint(first.x, first.y)) !== first.control
    ) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    first = { control, at, x, y };
  };

  document.addEventListener('pointerdown', (event) => void (finger = event.pointerType === 'touch'), { capture: true });
  // It would take the focus along, from the safe answer of the question.
  document.addEventListener('mousedown', onPress, { capture: true });
  document.addEventListener('click', onPress, { capture: true });
}
