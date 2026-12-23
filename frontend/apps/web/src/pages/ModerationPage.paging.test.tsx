import { render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAnsweredRowFocus } from './ModerationPage.paging';

let answer: (id: string) => void;

/** Rows are written `a` while they wait for an answer and `a!` once they have one. */
function Rows({ rows }: { rows: string }) {
  const list = rows.split(' ').filter(Boolean);
  const listRef = useRef<HTMLUListElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  answer = useAnsweredRowFocus(
    list.map((row) => row[0]!),
    list.filter((row) => !row.endsWith('!')),
    listRef,
    headingRef,
  );
  return (
    <>
      <h2 ref={headingRef}>Heading</h2>
      <button type="button">Elsewhere</button>
      <ul ref={listRef}>
        {list.map((row) => (
          <li key={row[0]}>{row[0]}</li>
        ))}
      </ul>
    </>
  );
}

describe('useAnsweredRowFocus (RVP-19)', () => {
  const before = Element.prototype.scrollIntoView;
  afterEach(() => {
    vi.restoreAllMocks();
    Element.prototype.scrollIntoView = before;
  });

  // The row before the last one can stand above the screen. A click is not followed by a jump.
  it.each([
    ['brings the row into view for a keyboard user', true, 1],
    ['does not scroll after a click', false, 0],
  ])('%s', (_what, keyboard, scrolls) => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':focus-visible' ? keyboard : matches.call(this, selector);
    });
    const { rerender } = render(<Rows rows="a b" />);
    answer('b');
    rerender(<Rows rows="a" />);
    expect(screen.getByText('a')).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledTimes(scrolls);
    if (scrolls) expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it.each([
    ['the row in its place', 'a b c', 'b', 'a c', 'c'],
    ['the last row', 'a b c', 'c', 'a b', 'b'],
    ['the heading of an empty list', 'a', 'a', '', 'Heading'],
    ['the answered row while the list has it, wherever it is now', 'a b', 'a', 'x y a! b', 'a'],
  ])('goes to %s', (_where, before, answered, after, focused) => {
    const { rerender } = render(<Rows rows={before} />);
    answer(answered);
    rerender(<Rows rows={after} />);
    expect(screen.getByText(focused)).toHaveFocus();
  });

  it('waits until the answered row no longer waits for an answer', () => {
    const { rerender } = render(<Rows rows="a b" />);
    answer('a');
    rerender(<Rows rows="x a b" />);
    expect(document.body).toHaveFocus();
    rerender(<Rows rows="x b" />);
    expect(screen.getByText('x')).toHaveFocus();
  });

  it('stays out of it once the user had moved on, also when the list changes later', () => {
    const { rerender } = render(<Rows rows="a b c" />);
    answer('a');
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();
    rerender(<Rows rows="b c" />);
    expect(elsewhere).toHaveFocus();

    elsewhere.blur();
    rerender(<Rows rows="c" />);
    expect(document.body).toHaveFocus();
  });
});
