import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { AppToaster } from '@/components/AppToaster';
import { showError, showErrorWithCopyableText, showInfo, showSuccess, showWarning } from './toast';

afterEach(() => {
  toast.dismiss();
});

describe('toast helpers', () => {
  it('provider renders success toasts', async () => {
    render(<AppToaster />);

    showSuccess('Profile saved.');

    expect(await screen.findByText('Profile saved.')).toBeInTheDocument();
  });

  it('deduplicates repeated messages by helper id', async () => {
    render(<AppToaster />);

    showError('Could not save profile.');
    showError('Could not save profile.');

    await screen.findByText('Could not save profile.');
    await waitFor(() => {
      expect(screen.getAllByText('Could not save profile.')).toHaveLength(1);
    });
  });

  it('shows text to copy by hand under an error, selectable in one tap (#811)', async () => {
    render(<AppToaster />);

    showErrorWithCopyableText('Copy the link yourself:', 'https://www.openstreetmap.org/?mlat=38.42');

    expect(await screen.findByText('Copy the link yourself:')).toBeInTheDocument();
    const text = screen.getByText('https://www.openstreetmap.org/?mlat=38.42');
    expect(text.className.split(/\s+/)).toEqual(expect.arrayContaining(['select-all', 'break-all']));
  });

  it('gives rich toasts the app text colours, which meet WCAG AA on their backgrounds (CL-F30)', async () => {
    render(<AppToaster />);

    showWarning('Signed out on this device.');
    await screen.findByText('Signed out on this device.');

    const toaster = document.querySelector<HTMLElement>('[data-sonner-toaster]');
    expect(toaster?.style.getPropertyValue('--success-text')).toBe('rgb(var(--color-secondary))');
    expect(toaster?.style.getPropertyValue('--info-text')).toBe('rgb(var(--color-primary))');
    expect(toaster?.style.getPropertyValue('--warning-text')).toBe('rgb(var(--color-tertiary))');
    expect(toaster?.style.getPropertyValue('--error-text')).toBe('rgb(var(--color-error))');
  });
});

/** AY-20: every message went away after 4.5 s, the long ones before anybody could read them to the end. */
describe('how long a message stays', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const pass = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });

  it.each([
    ['a short success', showSuccess, 14, 4_000],
    ['a success of 100 characters', showSuccess, 100, 8_000],
    ['a warning of 100 characters', showWarning, 100, 8_000],
    ['an information of 100 characters', showInfo, 100, 8_000],
    ['a short error', showError, 14, 10_000],
    ['an error of 100 characters', showError, 100, 10_000],
    ['an error of 200 characters', showError, 200, 14_000],
    ['an error without a time of its own', (text: string) => toast.error(text), 14, 10_000],
  ])('keeps %s long enough to read it', (_message, show, length, time) => {
    const text = 'x'.repeat(length);
    render(<AppToaster />);

    show(text);
    pass(0);
    expect(screen.getByText(text)).toBeInTheDocument();

    pass(time - 100);
    expect(screen.getByText(text).closest('li')).toHaveAttribute('data-removed', 'false');

    pass(1_000);
    expect(screen.queryByText(text)).toBeNull();
  });
});
