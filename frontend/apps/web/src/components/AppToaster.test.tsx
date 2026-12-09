import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it } from 'vitest';
import { AppToaster } from '@/components/AppToaster';
import i18n from '@/i18n';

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
    expect(screen.getByRole('button', { name: 'Close notification' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'After' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Close notification' })).toHaveFocus();
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(second).toHaveFocus();

    expect(returnedToSecond).toBe(1);
  });

  it.each([['Enter', '{Enter}'], ['Space', ' ']])(
    'returns focus to the control it came from when the last toast is closed with %s',
    async (_key, keys) => {
      const user = userEvent.setup();
      render(<Page />);
      act(() => {
        toast.success('Saved.');
      });
      await screen.findByText('Saved.');
      const second = screen.getByRole('button', { name: 'Second' });
      second.focus();

      await user.tab();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Close notification' })).toHaveFocus();
      await user.keyboard(keys);

      await waitFor(() => expect(screen.queryByText('Saved.')).not.toBeInTheDocument());
      await waitFor(() => expect(second).toHaveFocus());
    },
  );

  it('returns focus to the control it came from when a focused toast expires', async () => {
    const user = userEvent.setup();
    render(<Page />);
    act(() => {
      toast.success('Saved.', { duration: 300 });
    });
    const item = (await screen.findByText('Saved.')).closest('li')!;
    const second = screen.getByRole('button', { name: 'Second' });
    second.focus();

    await user.tab();
    expect(item).toHaveFocus();

    await waitFor(() => expect(screen.queryByText('Saved.')).not.toBeInTheDocument(), { timeout: 3_000 });
    await waitFor(() => expect(second).toHaveFocus());
  });

  it('leaves focus alone when the control it came from can no longer take it', async () => {
    const user = userEvent.setup();
    render(<Page />);
    act(() => {
      toast.success('Saved.');
    });
    await screen.findByText('Saved.');
    const second = screen.getByRole('button', { name: 'Second' });
    second.focus();

    await user.tab();
    await user.tab();
    second.setAttribute('disabled', '');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(screen.queryByText('Saved.')).not.toBeInTheDocument());
    expect(document.activeElement).toBe(document.body);
  });
});

/** WX-14: sonner named the region "Notifications" and every close button "Close toast". */
describe('AppToaster names', () => {
  it('names the region and the close buttons in the page language', async () => {
    await act(async () => {
      await i18n.changeLanguage('tr');
    });
    try {
      render(<Page />);
      act(() => {
        toast('Kaydedildi');
      });
      expect(await screen.findByRole('button', { name: 'Bildirimi kapat' })).toBeInTheDocument();
      expect(screen.getByRole('region', { name: /^Bildirimler/ })).toBeInTheDocument();
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });
});
