import type { Spot } from '@parkio/types';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parkingKeys } from '@/data/keys';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { MySpotsPage } from './MySpotsPage';

const spot: Spot = {
  id: '0b8f6c3a-0000-0000-0000-000000000001',
  mediaId: '0b8f6c3a-0000-0000-0000-0000000000a1',
  latitude: 41.01,
  longitude: 28.97,
  addressText: '12 Curb Lane',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
  createdAt: '2026-06-13T10:00:00Z',
  updatedAt: '2026-06-13T10:00:00Z',
  ownerUserId: '0b8f6c3a-0000-0000-0000-0000000000b1',
  confidenceScore: 80,
  verificationCount: 0,
  filledReportCount: 0,
  endReason: null,
};
const other: Spot = { ...spot, id: '0b8f6c3a-0000-0000-0000-000000000002', addressText: '7 Harbour Road' };
const withdrawn: Partial<Spot> = {
  status: 'EXPIRED',
  endReason: 'WITHDRAWN_BY_OWNER',
  expiresAt: '2026-06-13T10:30:00Z',
};

/** What the server holds. */
let stored: Spot[];
let sent: string[];

function serve(spots: Spot[], arrives: (id: string) => Response | Promise<Response> = takeBack) {
  stored = spots;
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/moderation/cases/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/parking/my-spots`, () => HttpResponse.json(stored)),
    http.post(`${API_BASE}/parking/spots/:spotId/withdraw`, ({ params }) => {
      sent.push(String(params.spotId));
      return arrives(String(params.spotId));
    }),
  );
}
function takeBack(id: string) {
  stored = stored.map((one) => (one.id === id ? { ...one, ...withdrawn } : one));
  return HttpResponse.json(stored.find((one) => one.id === id));
}

function renderPage() {
  return renderWithProviders(
    <main>
      <MySpotsPage />
    </main>,
    { authRoles: ['USER'], initialEntries: ['/my-spots'] },
  );
}

const item = async (address: string) =>
  within((await screen.findByRole('link', { name: address })).closest('li')!);
const offers = () => screen.queryAllByRole('button', { name: /^Withdraw listing/ }).map((one) => one.getAttribute('aria-label'));

beforeEach(() => {
  sent = [];
  vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
  vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
});

describe('taking an own spot back from the list (PG-2)', () => {
  it('names the spot on each button, and takes back only that one', async () => {
    serve([spot, other]);
    renderPage();
    const user = userEvent.setup();
    const mine = await item('12 Curb Lane');
    expect(offers()).toEqual(['Withdraw listing, 12 Curb Lane', 'Withdraw listing, 7 Harbour Road']);

    await user.click(mine.getByRole('button', { name: 'Withdraw listing, 12 Curb Lane' }));
    await user.click(
      within(mine.getByRole('dialog', { name: 'Withdraw this listing?' })).getByRole('button', { name: 'Withdraw' }),
    );

    expect(await mine.findByText('Withdrawn')).toBeInTheDocument();
    expect(mine.getByText('You withdrew this listing; it is not on the map.')).toBeInTheDocument();
    // No countdown, but the moment it was taken back.
    expect(mine.queryByText(/hours? left|h left|m left/)).not.toBeInTheDocument();
    expect(mine.getByText(/^ended /)).toBeInTheDocument();
    expect(mine.queryByText('Shown on the map; its listing has ended.')).not.toBeInTheDocument();
    expect(mine.queryByRole('link', { name: /on map$/ })).not.toBeInTheDocument();
    // The keyboard goes on with the same spot.
    expect(mine.getByRole('link', { name: '12 Curb Lane' })).toHaveFocus();
    expect(offers()).toEqual(['Withdraw listing, 7 Harbour Road']);
    expect(sent).toEqual([spot.id]);
    expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith('Your listing was withdrawn.');
  });

  it('offers it for every spot that is not over, and never for a server that cannot do it', async () => {
    const statuses = [
      'PENDING_VALIDATION',
      'PENDING_REVIEW',
      'ACTIVE',
      'VERIFIED',
      'SUSPICIOUS',
      'FILLED',
      'EXPIRED',
      'REJECTED',
      'REVIEW_FAILED',
    ] as const;
    const own = (status: (typeof statuses)[number], n: number): Spot => ({
      ...spot,
      id: `0b8f6c3a-0000-0000-0000-00000000001${n}`,
      addressText: status,
      status,
      expiresAt: status.startsWith('PENDING') ? null : spot.expiresAt,
    });
    serve([...statuses.map(own), { ...other, endReason: undefined }]);
    renderPage();
    await item('7 Harbour Road');

    expect(offers()).toEqual(
      ['PENDING_VALIDATION', 'PENDING_REVIEW', 'ACTIVE', 'VERIFIED', 'SUSPICIOUS'].map((one) => `Withdraw listing, ${one}`),
    );
  });

  it('names a spot without an address by its position', async () => {
    serve([{ ...spot, addressText: null }]);
    renderPage();

    expect(await screen.findByRole('button', { name: 'Withdraw listing, 41.01, 28.97' })).toBeInTheDocument();
  });

  it('shows a spot that was taken back elsewhere as withdrawn, not as expired', async () => {
    serve([{ ...spot, ...withdrawn }, { ...other, status: 'EXPIRED' }]);
    renderPage();

    const mine = await item('12 Curb Lane');
    expect(mine.getByText('Withdrawn')).toBeInTheDocument();
    expect(mine.queryByText('Expired')).not.toBeInTheDocument();
    expect(mine.getByText('You withdrew this listing; it is not on the map.')).toBeInTheDocument();
    expect((await item('7 Harbour Road')).getByText('Expired')).toBeInTheDocument();
  });

  it('says a refusal beside its own spot, whose state it reads again', async () => {
    serve([spot, other], (id) => {
      stored = stored.map((one) => (one.id === id ? { ...one, status: 'FILLED' } : one));
      return HttpResponse.json(apiErrorBody('SPOT_NOT_WITHDRAWABLE', 'Internal text'), { status: 409 });
    });
    renderPage();
    const user = userEvent.setup();
    const mine = await item('12 Curb Lane');
    await user.click(mine.getByRole('button', { name: /^Withdraw listing/ }));
    await user.click(mine.getByRole('button', { name: 'Withdraw' }));

    expect(await mine.findByRole('alert')).toHaveTextContent('Your listing changed in the meantime');
    expect(await mine.findByText('Filled')).toBeInTheDocument();
    expect(mine.getByRole('link', { name: '12 Curb Lane' })).toHaveFocus();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(offers()).toEqual(['Withdraw listing, 7 Harbour Road']);
    expect(toast.showError).not.toHaveBeenCalled();
  });

  it('takes the refusal back once the spot can be withdrawn after all', async () => {
    serve([spot, other], (id) => {
      stored = stored.map((one) => (one.id === id ? { ...one, status: 'FILLED' } : one));
      return HttpResponse.json(apiErrorBody('SPOT_NOT_WITHDRAWABLE', 'Internal text'), { status: 409 });
    });
    const { queryClient } = renderPage();
    const user = userEvent.setup();
    const mine = await item('12 Curb Lane');
    await user.click(mine.getByRole('button', { name: /^Withdraw listing/ }));
    await user.click(mine.getByRole('button', { name: 'Withdraw' }));
    expect(await mine.findByRole('alert')).toHaveTextContent('can no longer be withdrawn');
    await waitFor(() => expect(offers()).toEqual(['Withdraw listing, 7 Harbour Road']));

    // Whoever took the spot gives it back within the undo time, and the list is read again.
    stored = [spot, other];
    await act(() => queryClient.refetchQueries({ queryKey: parkingKeys.mySpots(), exact: true }));

    await waitFor(() => expect(offers()).toHaveLength(2));
    await waitFor(() => expect(mine.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('goes on with the list when the spot is no longer in the account', async () => {
    serve([spot, other], () => {
      stored = [other];
      return HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Internal text'), { status: 404 });
    });
    renderPage();
    const user = userEvent.setup();
    const mine = await item('12 Curb Lane');
    await user.click(mine.getByRole('button', { name: /^Withdraw listing/ }));
    await user.click(mine.getByRole('button', { name: 'Withdraw' }));

    await waitFor(() => expect(screen.queryByRole('link', { name: '12 Curb Lane' })).not.toBeInTheDocument());
    expect(toast.showError).toHaveBeenCalledExactlyOnceWith(
      'This listing is no longer in your account. My spots shows your current listings.',
    );
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'My spots' })).toHaveFocus());
  });

  it('leaves the keyboard on another spot when the one that is gone leaves the list', async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    serve([spot, other], async () => {
      await released;
      stored = [other];
      return HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Internal text'), { status: 404 });
    });
    renderPage();
    const user = userEvent.setup();
    const mine = await item('12 Curb Lane');
    await user.click(mine.getByRole('button', { name: /^Withdraw listing/ }));
    await user.click(mine.getByRole('button', { name: 'Withdraw' }));
    const elsewhere = screen.getByRole('link', { name: '7 Harbour Road' });
    act(() => elsewhere.focus());
    release();

    await waitFor(() => expect(screen.queryByRole('link', { name: '12 Curb Lane' })).not.toBeInTheDocument());
    expect(elsewhere).toHaveFocus();
  });

  it('is in Turkish for a Turkish reader', async () => {
    await withLocale('tr');
    serve([spot, { ...other, ...withdrawn }]);
    renderPage();

    expect(await screen.findByRole('button', { name: 'Paylaşımı geri çek, 12 Curb Lane' })).toHaveTextContent(
      'Paylaşımı geri çek',
    );
    const taken = await item('7 Harbour Road');
    expect(taken.getByText('Geri çekildi')).toBeInTheDocument();
    expect(taken.getByText('Bu paylaşımı geri çektiniz; yer haritada gösterilmiyor.')).toBeInTheDocument();
  });
});
