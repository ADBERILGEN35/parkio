import type { ParkingSessionResponse } from '@parkio/types';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '@/test/server';
// `renderCard` imports it afresh in each test. The first import reads the app's whole runtime, 3 to 5 s on
// a busy machine: here it is part of loading this file, there it was part of the first test's 5 s.
import '@/test/utils';
import { ActiveParkingSessionErrorCard } from './ActiveParkingSessionCard';

const file = vi.hoisted(() => ({ fails: false, stalls: false, remembered: false, askedAgain: [] as string[] }));

const chunkError = () => new TypeError('Failed to fetch dynamically imported module: /assets/Details.js');

function Details({ session }: { session: ParkingSessionResponse }) {
  return (
    <div role="region" aria-label={`Record ${session.id}`}>
      <button type="button">Find my car</button>
    </div>
  );
}

// As in Chromium: an import that failed fails for good, and only a new address is asked for.
vi.mock('./parkingOnDemand', () => ({
  ParkHerePinDialog: () => null,
  PlaceJustLeft: () => null,
  get ActiveParkingSessionDetails() {
    file.remembered ||= file.fails;
    if (file.remembered) throw chunkError();
    return Details;
  },
}));

vi.mock('@/lib/importAgain', async (importOriginal) => {
  const { importAgain } = await importOriginal<typeof import('@/lib/importAgain')>();
  return {
    importAgain: (load: () => Promise<unknown>) =>
      importAgain(file.stalls ? () => new Promise(() => {}) : load, async (address) => {
        file.askedAgain.push(address.replace(/\d+$/, 'N'));
        if (file.fails) throw chunkError();
        return { ActiveParkingSessionDetails: Details, ParkHerePinDialog: () => null };
      }),
  };
});

const NOT_LOADED =
  'Part of Parkio could not be loaded. Check your connection; if it keeps failing, reload the page. Anything typed on this page will be lost.';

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

/** The reload offers of the modules that `renderCard` loaded. */
async function spyOnReloadOffers() {
  const toast = await import('@/lib/toast');
  return vi.spyOn(toast, 'showErrorWithReload').mockImplementation(() => undefined);
}

/** Long enough for the check of a failed file, which the test server answers at once. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));

beforeEach(() => {
  file.fails = false;
  file.stalls = false;
  file.remembered = false;
  file.askedAgain = [];
  // The failed file is still on the server: a failed request, not a new release.
  server.use(http.head('*/assets/Details.js', () => new HttpResponse(null)));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ActiveParkingSessionCard, whose content loads when a record is running', () => {
  it('says that it loads, for screen readers only, until its file is there', async () => {
    await renderCard();

    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    expect(screen.getByRole('status')).not.toHaveClass('glass-panel');
    expect(await screen.findByRole('region', { name: 'Record one' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('offers a retry when the file does not arrive, and keeps the keyboard on the card', async () => {
    file.fails = true;
    await renderCard();

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your parked location");
    file.fails = false;
    file.askedAgain = [];
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // On screen this time: the error it replaces was.
    expect(screen.getByRole('status')).toHaveClass('glass-panel');

    const card = await screen.findByRole('region', { name: 'Record one' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.body).not.toHaveFocus();
    expect(document.activeElement).toContainElement(card);
    expect(file.askedAgain).toEqual(['/assets/Details.js?again=N']);
  });

  it('says so again when the retry fails too, and only then offers the reload of the page', async () => {
    file.fails = true;
    await renderCard();
    const offerReload = await spyOnReloadOffers();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    await settle();
    expect(offerReload).not.toHaveBeenCalled();
    await userEvent.setup().click(retry);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(offerReload).toHaveBeenCalledExactlyOnceWith(NOT_LOADED, 'Reload'));
  });

  it('does not wait for ever for a request that nobody answers', async () => {
    file.stalls = true;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await renderCard();
      const offerReload = await spyOnReloadOffers();
      await act(() => vi.advanceTimersByTimeAsync(9_000));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load your parked location");
      expect(offerReload).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(offerReload).toHaveBeenCalledExactlyOnceWith(NOT_LOADED, 'Reload');
    } finally {
      vi.useRealTimers();
    }
  });

  it('names a new version, and nothing else, when a release replaced the file', async () => {
    server.use(http.head('*/assets/Details.js', () => new HttpResponse(null, { status: 404 })));
    file.fails = true;
    await renderCard();
    const offerReload = await spyOnReloadOffers();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByRole('alert');
    await settle();

    expect(offerReload).toHaveBeenCalled();
    for (const [message] of offerReload.mock.calls) expect(message).toMatch(/^A new version of Parkio is available/);
  });

  it('does not offer the reload without a connection, which the reload needs too', async () => {
    file.fails = true;
    await renderCard();
    const offerReload = await spyOnReloadOffers();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByRole('alert');
    await settle();

    expect(offerReload).not.toHaveBeenCalled();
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
