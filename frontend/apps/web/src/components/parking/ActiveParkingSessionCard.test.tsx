import type { ParkingSessionResponse } from '@parkio/types';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '@/test/server';
import { ActiveParkingSessionErrorCard } from './ActiveParkingSessionCard';

const file = vi.hoisted(() => ({ fails: false, asked: 0 }));

vi.mock('./parkingOnDemand', () => ({
  ParkHerePinDialog: () => null,
  get ActiveParkingSessionDetails() {
    file.asked += 1;
    if (file.fails) throw new TypeError('Failed to fetch dynamically imported module: /assets/Details.js');
    return ({ session }: { session: ParkingSessionResponse }) => (
      <div role="region" aria-label={`Record ${session.id}`}>
        <button type="button">Find my car</button>
      </div>
    );
  },
}));

const session: ParkingSessionResponse = {
  id: 'one',
  status: 'ACTIVE',
  parkingSource: 'MANUAL',
  startedAt: '2026-07-25T12:00:00.000Z',
  endedAt: null,
  latitude: 38.42,
  longitude: 27.14,
  estimatedFee: null,
  lastConfirmedAt: null,
  completionType: null,
};

/** The file, once there, stays for the tab: each test starts with a fresh copy of the modules. */
async function renderCard() {
  vi.resetModules();
  const { ActiveParkingSessionCard } = await import('./ActiveParkingSessionCard');
  const { renderWithProviders } = await import('@/test/utils');
  return renderWithProviders(<ActiveParkingSessionCard session={session} onFocusCar={() => {}} />);
}

beforeEach(() => {
  file.fails = false;
  file.asked = 0;
  // The failed file is still on the server: a failed request, not a new release.
  server.use(http.head('*/assets/Details.js', () => new HttpResponse(null)));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ActiveParkingSessionCard, whose content loads when a record is running', () => {
  it('says that it loads, for screen readers only, until its file is there', async () => {
    await renderCard();

    expect(screen.getByRole('status', { name: 'Loading…' })).toHaveClass('sr-only');
    expect(await screen.findByRole('region', { name: 'Record one' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('offers a retry when the file does not arrive, and keeps the keyboard on the card', async () => {
    file.fails = true;
    await renderCard();

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your parked location");
    file.fails = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));

    const card = await screen.findByRole('region', { name: 'Record one' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.body).not.toHaveFocus();
    expect(document.activeElement).toContainElement(card);
  });

  it('says so again when the retry fails too, and offers the reload of the page', async () => {
    file.fails = true;
    await renderCard();
    const toast = await import('@/lib/toast');
    const offerReload = vi.spyOn(toast, 'showErrorWithReload').mockImplementation(() => undefined);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(file.asked).toBe(2);
    expect(offerReload).toHaveBeenCalledExactlyOnceWith(
      'Part of Parkio could not be loaded. Check your connection; if it keeps failing, reload the page. Anything typed on this page will be lost.',
      'Reload',
    );
  });
});

describe('ActiveParkingSessionErrorCard', () => {
  it('offers a retry', async () => {
    const onRetry = vi.fn();
    const { renderWithProviders } = await import('@/test/utils');
    renderWithProviders(<ActiveParkingSessionErrorCard onRetry={onRetry} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
