import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it } from 'vitest';
import { AppToaster } from '@/components/AppToaster';

afterEach(() => {
  act(() => {
    toast.dismiss();
  });
});

function Page() {
  return (
    <>
      <button type="button">First</button>
      <button type="button">Second</button>
      <AppToaster />
      <button type="button">After</button>
    </>
  );
}

describe('AppToaster keyboard', () => {
  it('moves on after the toast instead of returning to the control focused before it', async () => {
    const user = userEvent.setup();
    render(<Page />);
    act(() => {
      toast.success('Saved.');
    });
    const item = (await screen.findByText('Saved.')).closest('li')!;
    const second = screen.getByRole('button', { name: 'Second' });
    second.focus();
    // jsdom still lets the Tab land after sonner's refocus, so the refocus itself is what is counted.
    let returnedToSecond = 0;
    second.addEventListener('focus', () => {
      returnedToSecond += 1;
    });

    await user.tab();
    expect(item).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close toast' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'After' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Close toast' })).toHaveFocus();
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(second).toHaveFocus();

    expect(returnedToSecond).toBe(1);
  });

  it.each([['Enter', '{Enter}'], ['Space', ' ']])('closes the toast with %s on its close button', async (_key, keys) => {
    const user = userEvent.setup();
    render(<Page />);
    act(() => {
      toast.success('Saved.');
    });
    await screen.findByText('Saved.');

    screen.getByRole('button', { name: 'Close toast' }).focus();
    await user.keyboard(keys);

    await waitFor(() => expect(screen.queryByText('Saved.')).not.toBeInTheDocument());
  });
});
