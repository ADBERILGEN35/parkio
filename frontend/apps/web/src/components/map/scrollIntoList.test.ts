import { afterEach, describe, expect, it, vi } from 'vitest';
import { scrollIntoList } from './scrollIntoList';

function rect(top: number, bottom: number): DOMRect {
  return { top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) };
}

/** A page that clips its content, a list that scrolls inside it and one item of that list. */
function mount(listRect: DOMRect, itemRect: DOMRect, listOverflow = 'auto') {
  const page = document.createElement('div');
  page.style.overflow = 'hidden';
  const list = document.createElement('div');
  list.style.overflowY = listOverflow;
  const item = document.createElement('div');
  list.append(item);
  page.append(list);
  document.body.append(page);
  list.getBoundingClientRect = () => listRect;
  item.getBoundingClientRect = () => itemRect;
  const scrollBy = vi.fn();
  list.scrollBy = scrollBy;
  page.scrollBy = vi.fn();
  item.scrollIntoView = vi.fn();
  return { page, list, item, scrollBy };
}

describe('scrollIntoList', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('scrolls the list down to an item below its visible part, and nothing else', () => {
    const { page, item, scrollBy } = mount(rect(100, 400), rect(450, 520));

    scrollIntoList(item);

    expect(scrollBy).toHaveBeenCalledWith({ top: 120, behavior: 'smooth' });
    expect(page.scrollBy).not.toHaveBeenCalled();
    expect(item.scrollIntoView).not.toHaveBeenCalled();
  });

  it('scrolls the list up to an item above its visible part', () => {
    const { item, scrollBy } = mount(rect(100, 400), rect(40, 90));

    scrollIntoList(item);

    expect(scrollBy).toHaveBeenCalledWith({ top: -60, behavior: 'smooth' });
  });

  it('stops at the top edge of an item taller than the list', () => {
    const { item, scrollBy } = mount(rect(100, 400), rect(150, 600));

    scrollIntoList(item);

    expect(scrollBy).toHaveBeenCalledWith({ top: 50, behavior: 'smooth' });
  });

  it("keeps clear of the list's lower part that lies below the screen, as its scroll padding says", () => {
    const { list, item, scrollBy } = mount(rect(100, 700), rect(450, 520));
    list.style.scrollPaddingBottom = '300px';

    scrollIntoList(item);

    expect(scrollBy).toHaveBeenCalledWith({ top: 120, behavior: 'smooth' });
  });

  it('leaves an item that is already in view where it is', () => {
    const { item, scrollBy } = mount(rect(100, 400), rect(200, 260));

    scrollIntoList(item);

    expect(scrollBy).not.toHaveBeenCalled();
  });

  it('does nothing when no ancestor scrolls', () => {
    const { item, scrollBy } = mount(rect(100, 400), rect(450, 520), 'hidden');

    scrollIntoList(item);

    expect(scrollBy).not.toHaveBeenCalled();
    expect(item.scrollIntoView).not.toHaveBeenCalled();
  });
});
