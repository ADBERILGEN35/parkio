import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef } from 'react';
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

describe('InlineConfirmPanel', () => {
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
