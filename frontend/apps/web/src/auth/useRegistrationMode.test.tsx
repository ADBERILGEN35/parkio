import { act, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { useRegistrationModeState, type RegistrationModeState } from './useRegistrationMode';

let latest: RegistrationModeState | undefined;

function Probe() {
  latest = useRegistrationModeState();
  return <p>{`${latest.mode} ${latest.confirmed ? 'confirmed' : 'unconfirmed'}`}</p>;
}

describe('useRegistrationModeState', () => {
  it('ends a failed re-check unconfirmed, after a confirmed answer', async () => {
    let fail = false;
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () =>
        fail
          ? HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 })
          : HttpResponse.json({ mode: 'CLOSED' })),
    );
    renderWithProviders(<Probe />);

    expect(await screen.findByText('CLOSED confirmed')).toBeInTheDocument();

    fail = true;
    act(() => latest?.retry());

    expect(await screen.findByText('UNAVAILABLE unconfirmed')).toBeInTheDocument();
  });

  it('reports an unknown mode as closed, unconfirmed', async () => {
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () => HttpResponse.json({ mode: 'WAITLIST' })),
    );
    renderWithProviders(<Probe />);

    await waitFor(() => expect(screen.getByText('CLOSED unconfirmed')).toBeInTheDocument());
  });
});
