import { Button, type ButtonProps } from '@parkio/ui';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FormEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';

// The forms that use it are tried in a browser: e2e/forms-keep-focus.spec.ts.
describe('a busy button', () => {
  it('is announced as busy and out of use, and is not `disabled`', () => {
    const { rerender } = render(<Button busy>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();

    rerender(<Button busy={false}>Save</Button>);
    expect(button).not.toHaveAttribute('aria-busy');
    expect(button).not.toHaveAttribute('aria-disabled');
  });

  it('keeps the focus, which a button that becomes `disabled` loses', async () => {
    const save = (props: ButtonProps) => <Button {...props}>Save</Button>;
    const frames = async () => {
      for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
    };
    const { rerender } = render(save({}));
    const button = screen.getByRole('button', { name: 'Save' });
    button.focus();
    rerender(save({ busy: true }));
    await frames();
    expect(button).toHaveFocus();

    rerender(save({ disabled: true }));
    await frames();
    expect(button).not.toHaveFocus();
  });

  it('swallows the press, for itself and for what stands around it', async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    const onRow = vi.fn();
    const { rerender } = render(
      <div onClick={onRow}>
        <Button busy onClick={onPress}>
          Save
        </Button>
      </div>,
    );
    const button = screen.getByRole('button', { name: 'Save' });
    await user.click(button);
    button.focus();
    await user.keyboard('{Enter} ');
    expect(onPress).not.toHaveBeenCalled();
    expect(onRow).not.toHaveBeenCalled();

    rerender(
      <div onClick={onRow}>
        <Button onClick={onPress}>Save</Button>
      </div>,
    );
    await user.click(button);
    expect(onPress).toHaveBeenCalledOnce();
    expect(onRow).toHaveBeenCalledOnce();
  });

  it('does not send its form, by a press or by Enter in a field', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: FormEvent) => event.preventDefault());
    const form = (busy: boolean) => (
      <form onSubmit={onSubmit}>
        <input aria-label="Name" />
        <Button type="submit" busy={busy}>
          Save
        </Button>
      </form>
    );
    const { rerender } = render(form(true));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Ada{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();

    rerender(form(false));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), '{Enter}');
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('treats `aria-disabled` alone the same way, without calling it busy', async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    render(
      <Button aria-disabled="true" onClick={onPress}>
        Clear
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Clear' });
    await user.click(button);
    expect(onPress).not.toHaveBeenCalled();
    expect(button).not.toHaveAttribute('aria-busy');
  });
});
