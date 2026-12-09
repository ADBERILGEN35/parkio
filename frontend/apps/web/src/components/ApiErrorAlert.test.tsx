import { NetworkError, ParkioApiError } from '@parkio/api-client';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders, withLocale } from '@/test/utils';
import { ApiErrorAlert } from './ApiErrorAlert';
import { FriendlyApiErrorMessage } from './FriendlyApiErrorMessage';

function conflict() {
  return new ParkioApiError(409, {
    code: 'EMAIL_ALREADY_EXISTS',
    message: 'Email is already registered.',
    traceId: 'trace-674',
    timestamp: '2026-11-30T10:00:00Z',
  });
}

/**
 * #674 (X-02): the web error panel labelled the code and the trace id "Code:" and "Trace:", and the
 * shared fallback said "Something went wrong", in every language.
 */
describe('error panel copy', () => {
  it('labels the code and the trace id in Turkish', async () => {
    await withLocale('tr');
    renderWithProviders(<ApiErrorAlert error={conflict()} />);

    expect(await screen.findByText('Bu e-posta adresi zaten kayıtlı.')).toBeInTheDocument();
    expect(screen.getByText('Hata kodu: EMAIL_ALREADY_EXISTS')).toBeInTheDocument();
    expect(screen.getByText('Tanılama kimliği: trace-674')).toBeInTheDocument();
    expect(screen.queryByText(/^(Code|Trace):/)).not.toBeInTheDocument();
  });

  it('keeps the English labels in English', async () => {
    renderWithProviders(<ApiErrorAlert error={conflict()} />);

    expect(await screen.findByText('Code: EMAIL_ALREADY_EXISTS')).toBeInTheDocument();
    expect(screen.getByText('Trace: trace-674')).toBeInTheDocument();
  });

  it('falls back to the Turkish generic message for an error without an API response', async () => {
    await withLocale('tr');
    renderWithProviders(<FriendlyApiErrorMessage error={new NetworkError()} />);

    expect(await screen.findByText('Bir şeyler ters gitti. Lütfen yeniden deneyin.')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong. Please try again.')).not.toBeInTheDocument();
  });
});

/** E2E-WE-41: a failed read offered "try again" in words but nothing to press. */
describe('FriendlyApiErrorMessage retry', () => {
  it('offers "Try again" that asks again, and waits while the retry runs', async () => {
    const onRetry = vi.fn();
    const { rerender } = renderWithProviders(
      <FriendlyApiErrorMessage error={new NetworkError('offline')} onRetry={onRetry} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<FriendlyApiErrorMessage error={new NetworkError('offline')} onRetry={onRetry} retrying />);
    // The shared retry (RetryableErrorAlert): the button stays focusable and says it waits.
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('offers nothing to press where the page gives no retry', () => {
    renderWithProviders(<FriendlyApiErrorMessage error={new NetworkError('offline')} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
