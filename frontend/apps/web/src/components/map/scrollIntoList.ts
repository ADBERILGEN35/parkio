/**
 * Brings `element` into view inside the list that scrolls it, and moves nothing else.
 * `Element.scrollIntoView` also scrolls every other ancestor it can, clipped ones included:
 * on phones that pushed the whole map page out of the viewport, where nothing scrolls it back.
 */
export function scrollIntoList(element: HTMLElement | null): void {
  if (!element) return;
  const list = scrollingAncestor(element);
  if (!list) return;
  const item = element.getBoundingClientRect();
  const view = list.getBoundingClientRect();
  // The phone sheet's list reaches below the screen: its scroll padding is the part that does.
  const bottom = view.bottom - (Number.parseFloat(getComputedStyle(list).scrollPaddingBottom) || 0);
  let top = 0;
  if (item.top < view.top) top = item.top - view.top;
  // Never past the item's own top edge, for an item taller than the list.
  else if (item.bottom > bottom) top = Math.min(item.bottom - bottom, item.top - view.top);
  // `scrollBy` is not implemented in jsdom, hence the optional call.
  if (top !== 0) list.scrollBy?.({ top, behavior: 'smooth' });
}

function scrollingAncestor(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}
