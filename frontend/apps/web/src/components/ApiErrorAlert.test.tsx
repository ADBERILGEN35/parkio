import { NetworkError, ParkioApiError } from '@parkio/api-client';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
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
