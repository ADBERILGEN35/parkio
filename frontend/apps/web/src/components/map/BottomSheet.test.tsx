import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BottomSheet, type BottomSheetProps, type SheetState } from './BottomSheet';
import { COLLAPSED_PEEK } from './collapsedPeek';

function Harness({ initial = 'collapsed' as SheetState }) {
  const [state, setState] = useState<SheetState>(initial);
  return (
    <div>
      <span data-testid="state">{state}</span>
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setState('collapsed')}
      >
        collapse-sheet
      </button>
      <BottomSheet
        state={state}
        onStateChange={setState}
        ariaLabel="Results"
        handleAriaLabel={`Results, ${state}. Drag or use arrow keys to resize.`}
      >
        <button type="button">Sheet body content</button>
      </BottomSheet>
    </div>
  );
}

/** The drag handle is the button whose accessible name describes the sheet. */
function handle() {
  return screen.getByRole('button', { name: /Results,/ });
}

function dispatchPointer(
  element: HTMLElement,
  type: 'pointerDown' | 'pointerMove' | 'pointerUp',
  clientY: number,
) {
  const event = createEvent[type](element, { pointerId: 1 });
  Object.defineProperty(event, 'clientY', { value: clientY });
  fireEvent(element, event);
}

/** jsdom lays nothing out: gives the sheet and its container the heights a phone would. */
function stubHeights({ sheet, container }: { sheet: number; container: number }) {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(sheet);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(container);
}

function sheetElement(state: SheetState, props: Partial<BottomSheetProps> = {}) {
  return (
    <BottomSheet
      state={state}
      onStateChange={() => {}}
      ariaLabel="Results"
      handleAriaLabel={`Results, ${state}.`}
      {...props}
    >
      <p>Sheet body</p>
    </BottomSheet>
  );
}

describe('BottomSheet', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows the peek footer outside the handle and outside the hidden content', () => {
    render(
      <BottomSheet
        state="collapsed"
        onStateChange={() => {}}
        ariaLabel="Results"
        handleAriaLabel="Results, collapsed."
        peekFooter={<span>Map credits</span>}
      >
        <p>Sheet body</p>
      </BottomSheet>,
    );
    const footer = screen.getByText('Map credits');
    expect(handle()).not.toContainElement(footer);
    expect(footer.closest('[aria-hidden="true"]')).toBeNull();
    expect(footer.closest('[inert]')).toBeNull();
  });

  it('leaves a given top inset free and otherwise uses the whole container', () => {
    stubHeights({ sheet: 640, container: 676 });
    const { rerender } = render(sheetElement('expanded'));
    const sheet = screen.getByRole('region', { name: 'Results' });
    expect(sheet.style.transform).toBe('translateY(0px)');

    // It moves down by what is missing and keeps its box: a new height would shift the layout.
    const { height, maxHeight } = sheet.style;
    rerender(sheetElement('expanded', { topInset: 140 }));
    expect(sheet.style.transform).toBe('translateY(104px)');
    expect(sheet.style.height).toBe(height);
    expect(sheet.style.maxHeight).toBe(maxHeight);
  });

  it('covers less of a short screen when half open, and never less than its first rows', () => {
    vi.stubGlobal('innerHeight', 740);
    stubHeights({ sheet: 651, container: 676 });
    const onRevealedHeightChange = vi.fn();
    const props = { topInset: 104, onRevealedHeightChange };
    const { rerender, unmount } = render(sheetElement('half', props));
    expect(onRevealedHeightChange).toHaveBeenLastCalledWith(expect.closeTo(740 * 0.48), 'half');
    rerender(sheetElement('collapsed', props));
    expect(onRevealedHeightChange).toHaveBeenLastCalledWith(COLLAPSED_PEEK, 'collapsed');
    unmount();

    // 360x520: the old half state left 44 px between the top overlay and the sheet.
    vi.stubGlobal('innerHeight', 520);
    stubHeights({ sheet: 456, container: 456 });
    const short = render(sheetElement('half', props));
    expect(onRevealedHeightChange).toHaveBeenLastCalledWith(456 - 104 - 144, 'half');
    short.unmount();

    // 320x480, and a taller overlay: the rows the sheet must show win.
    vi.stubGlobal('innerHeight', 480);
    stubHeights({ sheet: 416, container: 416 });
    const shortest = render(sheetElement('half', { ...props, topInset: 150 }));
    expect(onRevealedHeightChange).toHaveBeenLastCalledWith(COLLAPSED_PEEK + 80, 'half');
    // With the map beside it, the sheet takes what there is.
    shortest.rerender(sheetElement('half', { ...props, topInset: 150, contentBeside: true }));
    expect(onRevealedHeightChange).toHaveBeenLastCalledWith(416 - 150, 'half');
  });

  it('lets the last row scroll above the part of the sheet that lies below the screen', () => {
    stubHeights({ sheet: 640, container: 640 });
    const { rerender } = render(sheetElement('expanded'));
    const content = screen.getByText('Sheet body').parentElement!;
    expect(Number.parseFloat(content.style.scrollPaddingBottom)).toBe(0);

    rerender(sheetElement('half'));
    const hidden = Number(/translateY\((.+)px\)/.exec(screen.getByRole('region').style.transform)![1]);
    expect(hidden).toBeGreaterThan(0);
    expect(content.style.scrollPaddingBottom).toBe(`${hidden}px`);
    expect(content.style.paddingBottom).toContain(`${hidden}px`);
  });

  it('keeps its content mounted but hidden from the accessibility tree while collapsed', () => {
    render(<Harness />);
    const content = screen.getByRole('button', { name: 'Sheet body content', hidden: true });
    expect(content).toBeInTheDocument();
    expect(content.parentElement).toHaveAttribute('aria-hidden', 'true');
    expect(content.parentElement).toHaveAttribute('inert', '');
  });

  it('cycles snap states when the handle is tapped', async () => {
    const user = userEvent.setup();
    render(<Harness initial="collapsed" />);

    expect(screen.getByTestId('state')).toHaveTextContent('collapsed');
    await user.click(handle());
    expect(screen.getByTestId('state')).toHaveTextContent('half');
    await user.click(handle());
    expect(screen.getByTestId('state')).toHaveTextContent('expanded');
    await user.click(handle());
    expect(screen.getByTestId('state')).toHaveTextContent('collapsed');
  });

  it('resizes with the keyboard (arrow keys, Home, End)', async () => {
    const user = userEvent.setup();
    render(<Harness initial="collapsed" />);
    handle().focus();

    await user.keyboard('{ArrowUp}');
    expect(screen.getByTestId('state')).toHaveTextContent('half');
    await user.keyboard('{ArrowUp}');
    expect(screen.getByTestId('state')).toHaveTextContent('expanded');
    // Clamps at the top.
    await user.keyboard('{ArrowUp}');
    expect(screen.getByTestId('state')).toHaveTextContent('expanded');

    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId('state')).toHaveTextContent('half');

    await user.keyboard('{End}');
    expect(screen.getByTestId('state')).toHaveTextContent('collapsed');
    await user.keyboard('{Home}');
    expect(screen.getByTestId('state')).toHaveTextContent('expanded');
  });

  it('snaps one state per drag gesture', () => {
    render(<Harness initial="collapsed" />);
    const dragHandle = handle();

    dispatchPointer(dragHandle, 'pointerDown', 500);
    dispatchPointer(dragHandle, 'pointerMove', 430);
    dispatchPointer(dragHandle, 'pointerUp', 430);

    expect(screen.getByTestId('state')).toHaveTextContent('half');

    dispatchPointer(dragHandle, 'pointerDown', 430);
    dispatchPointer(dragHandle, 'pointerMove', 500);
    dispatchPointer(dragHandle, 'pointerUp', 500);

    expect(screen.getByTestId('state')).toHaveTextContent('collapsed');
  });

  it('exposes expanded state via aria-expanded', async () => {
    const user = userEvent.setup();
    render(<Harness initial="collapsed" />);
    expect(handle()).toHaveAttribute('aria-expanded', 'false');
    await user.click(handle());
    expect(handle()).toHaveAttribute('aria-expanded', 'true');
  });

  it('returns focus to the handle when collapsing from focused sheet content', async () => {
    const user = userEvent.setup();
    render(<Harness initial="half" />);

    const content = screen.getByRole('button', { name: 'Sheet body content' });
    content.focus();
    expect(content).toHaveFocus();
    const focusHandle = vi.spyOn(handle(), 'focus');

    await user.click(screen.getByRole('button', { name: 'collapse-sheet' }));
    expect(handle()).toHaveFocus();
    expect(screen.getByTestId('state')).toHaveTextContent('collapsed');
    // The sheet is still sliding then: a focus that scrolls would move the page under it.
    expect(focusHandle).toHaveBeenCalledWith({ preventScroll: true });
  });
});
