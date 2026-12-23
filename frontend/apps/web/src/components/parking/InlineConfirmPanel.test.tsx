import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { InlineConfirmPanel } from './InlineConfirmPanel';

function Panel({ onDismiss }: { onDismiss: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  return (
    <>
      <button type="button">behind</button>
      <InlineConfirmPanel labelledBy="title" onDismiss={onDismiss} initialFocusRef={title}>
        <h2 id="title" ref={title} tabIndex={-1}>
          Question
        </h2>
        <input aria-label="search" onKeyDown={(event) => event.key === 'Escape' && event.currentTarget.value && event.preventDefault()} />
        <button type="button">last</button>
      </InlineConfirmPanel>
    </>
  );
}

/** The question takes the place of the button that asked it. */
function Swapped() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return open ? (
    <InlineConfirmPanel title="Question" onDismiss={() => setOpen(false)} returnFocusRef={trigger}>
      <button type="button">keep</button>
    </InlineConfirmPanel>
  ) : (
    <button ref={trigger} type="button" onClick={() => setOpen(true)}>
      leave
    </button>
  );
}

describe('InlineConfirmPanel', () => {
  it('leaves the focus alone when the person works elsewhere by the time it closes', async () => {
    render(
      <>
        <Swapped />
        <input aria-label="note" />
      </>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'leave' }));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'keep' })).toHaveFocus());
    await user.click(screen.getByRole('textbox', { name: 'note' }));

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'leave' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'note' })).toHaveFocus();
  });

  it('gives the focus back to the button it took the place of (WM-19)', async () => {
    render(<Swapped />);
    const user = userEvent.setup();
    screen.getByRole('button', { name: 'leave' }).focus();
    await user.keyboard('{Enter}');
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'keep' })).toHaveFocus());

    await user.keyboard('{Escape}');
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'leave' })).toHaveFocus());
  });

  it('keeps the focus inside, also backwards from a title that took it first', async () => {
    render(<Panel onDismiss={vi.fn()} />);
    const user = userEvent.setup();
    await vi.waitFor(() => expect(screen.getByRole('heading')).toHaveFocus());

    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'last' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('textbox')).toHaveFocus();
  });

  it('stays open on an Escape that something inside it used', async () => {
    const onDismiss = vi.fn();
    render(<Panel onDismiss={onDismiss} />);
    const user = userEvent.setup();
    const search = screen.getByRole('textbox');
    await vi.waitFor(() => expect(screen.getByRole('heading')).toHaveFocus());

    await user.type(search, 'a{Escape}');
    expect(onDismiss).not.toHaveBeenCalled();
    await user.clear(search);
    await user.keyboard('{Escape}');
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
