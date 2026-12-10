import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { withLocale } from '@/test/utils';
import { PasswordInput } from './PasswordInput';

function renderField(props: Partial<Parameters<typeof PasswordInput>[0]> = {}) {
  const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
  const ref = createRef<HTMLInputElement>();
  render(
    <I18nextProvider i18n={i18n}>
      <form onSubmit={onSubmit}>
        <PasswordInput ref={ref} label="Password" autoComplete="current-password" {...props} />
        <button type="submit">Send</button>
      </form>
    </I18nextProvider>,
  );
  return { onSubmit, ref };
}

describe('PasswordInput', () => {
  it('hides the characters until asked, then shows them, and hides them again', async () => {
    const user = userEvent.setup();
    renderField();
    const field = screen.getByLabelText('Password');
    await user.type(field, 'typed-secret-1');

    expect(field).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(field).toHaveAttribute('type', 'text');
    expect(field).toHaveValue('typed-secret-1');

    await user.click(screen.getByRole('button', { name: 'Hide' }));
    expect(field).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Show' })).toBeInTheDocument();
  });

  it('points at its field, and leaves the label naming the field alone', () => {
    renderField();
    const field = screen.getByLabelText('Password');
    const control = screen.getByRole('button', { name: 'Show' });

    expect(control).toHaveAttribute('aria-controls', field.id);
    // Browser specs find fields by a label that is part of a longer one ("Password" in "Confirm password").
    expect(control.getAttribute('aria-label')).toBeNull();
    expect(control).not.toHaveAccessibleName(/password/i);
    expect(screen.getAllByLabelText(/password/i)).toEqual([field]);
  });

  it('never sends the form it is in', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderField();

    await user.click(screen.getByRole('button', { name: 'Show' }));

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('hides the characters again when the form is sent', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderField();
    const field = screen.getByLabelText('Password');
    await user.type(field, 'typed-secret-1');
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(field).toHaveAttribute('type', 'text');

    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(field).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Show' })).toBeInTheDocument();
  });

  it('keeps what the field needs: its id, its autocomplete, its error and the ref of the input', () => {
    const { ref } = renderField({ error: 'Enter your password' });
    const field = screen.getByLabelText(/^Password/);

    // The id the field had before the control, which password managers may have learned.
    expect(field).toHaveAttribute('id', 'password');
    expect(field).toHaveAttribute('autocomplete', 'current-password');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter your password');
    expect(ref.current).toBe(field);
  });

  it('names its control in Turkish', async () => {
    await withLocale('tr');
    const user = userEvent.setup();
    renderField({ label: 'Şifre' });

    await user.click(screen.getByRole('button', { name: 'Göster' }));
    expect(screen.getByRole('button', { name: 'Gizle' })).toBeInTheDocument();
    expect(screen.getByLabelText('Şifre')).toHaveAttribute('type', 'text');
  });
});
