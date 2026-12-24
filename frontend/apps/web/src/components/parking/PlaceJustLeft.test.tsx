import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createRef, useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { placeForShare, rememberPlaceJustLeft } from '@/data/parking/placeJustLeft';
import * as toast from '@/lib/toast';
import { ParkingCards } from '@/test/ParkingCards';
import { CLAIMED_RECORD, RECORD_NOW, RUNNING_RECORD, YESTERDAYS_RECORD, serveRecord } from '@/test/parkingRecord';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, resetAuth, signInAs, withLocale } from '@/test/utils';
// The cards load it on demand. Loaded with the tests, it is there when the first of them waits for it.
import './parkingOnDemand';
import { loadParkingParts } from './parkingParts';
import { PlaceJustLeft } from './PlaceJustLeft';

let runtime: WebAppRuntime;
let user: ReturnType<typeof userEvent.setup>;

beforeEach(async () => {
  vi.useFakeTimers({ now: RECORD_NOW, shouldAdvanceTime: true });
  user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
  for (const say of ['showSuccess', 'showError', 'showInfo'] as const) {
    vi.spyOn(toast, say).mockImplementation(() => undefined);
  }
  await loadParkingParts();
});

afterEach(() => {
  vi.useRealTimers();
});

const TITLE = 'Share the spot you just left';
const offer = () => screen.queryByRole('group', { name: TITLE });
const iParked = () => screen.findByRole('region', { name: 'Start parking session' });

const PLACE = { latitude: RUNNING_RECORD.latitude, longitude: RUNNING_RECORD.longitude };
const rememberPlace = (msAgo = 0) =>
  act(async () => {
    rememberPlaceJustLeft(runtime.queryClient, { ...PLACE, leftAt: Date.now() - msAgo });
    // The cache tells the page in a task of its own.
    await vi.advanceTimersByTimeAsync(1);
  });

const LEAVE = ['active-parking-leave', 'active-parking-confirm-leave'];
const CANCEL = ['active-parking-cancel', 'active-parking-confirm-cancel'];
const HAD_LEFT = ['active-parking-already-left', 'active-parking-confirm-stale-leave'];

async function press(...testIds: string[]) {
  for (const testId of testIds) await user.click(await screen.findByTestId(testId));
}

/** Longer than anything that could still bring the offer. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(1_000));

const lost = () => HttpResponse.error();

/** The first account has gone, as at the sign-in page, before the next one comes. */
function signInNextAccount() {
  act(() => resetAuth(runtime));
  act(() =>
    runtime.authStore.getState().setSession('other-access-token', {
      id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
      email: 'other@parkio.dev',
      status: 'ACTIVE',
      roles: ['USER'],
    }),
  );
}

describe('the end of a parking record (question (b))', () => {
  it('offers to share the place once the driver has left it, and the keyboard goes on there', async () => {
    serveRecord().endsAt('complete', { status: 'COMPLETED' });
    renderWithProviders(<ParkingCards />, { runtime });
    await press(...LEAVE);

    const region = await iParked();
    await waitFor(() => expect(offer()).toHaveFocus());
    expect(offer()).toHaveAccessibleDescription('If it is still free, take a photo; its location is already set.');
    expect(placeForShare(runtime.queryClient)).toEqual({ ...PLACE, leftAt: expect.any(Number) });
    // It stands before "I parked", so Tab goes through the offer first.
    expect(offer()!.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // "I parked" makes room for it on a phone.
    expect(region).toHaveAttribute('data-compact');
  });

  it.each([
    ['after a claim whose undo time is over', { ...CLAIMED_RECORD, claimUndoableUntil: null }, { status: 'COMPLETED', claimUndoResult: null }],
    ['when this clock is behind and the claim could not be undone any more', CLAIMED_RECORD, { status: 'COMPLETED', claimUndoResult: null }],
  ] as const)('offers it %s', async (_when, record, answer) => {
    serveRecord(record).endsAt('complete', answer);
    renderWithProviders(<ParkingCards />, { runtime });
    await press(...LEAVE);

    await waitFor(() => expect(offer()).toBeInTheDocument());
  });

  it('offers it when the answer was lost and the history says that the claim ended', async () => {
    serveRecord(CLAIMED_RECORD).endsAt('complete', lost);
    server.use(
      http.get(`${API_BASE}/parking/sessions/history`, () =>
        HttpResponse.json({ items: [{ ...CLAIMED_RECORD, status: 'COMPLETED' }], nextCursor: null }),
      ),
    );
    renderWithProviders(<ParkingCards />, { runtime });
    await press(...LEAVE);

    await waitFor(() => expect(offer()).toBeInTheDocument());
  });

  it.each([
    ['a cancel: nobody says that a car has just left', RUNNING_RECORD, 'cancel', { status: 'CANCELLED' }, CANCEL],
    ['"I already left", which can be about yesterday', YESTERDAYS_RECORD, 'complete', { status: 'COMPLETED' }, HAD_LEFT],
    ['leaving a claim gave the spot back: it is on the map again', CLAIMED_RECORD, 'complete', { status: 'CANCELLED', claimUndoResult: 'SPOT_REOPENED' }, LEAVE],
    ['leaving a claim did not give the spot back', CLAIMED_RECORD, 'complete', { status: 'CANCELLED', claimUndoResult: 'SPOT_STAYS_TAKEN' }, LEAVE],
    ['the answer was lost, and only the record is gone', RUNNING_RECORD, 'complete', lost, LEAVE],
    [
      'the record had ended elsewhere',
      RUNNING_RECORD,
      'complete',
      () => HttpResponse.json(apiErrorBody('PARKING_SESSION_NOT_ACTIVE', 'not active'), { status: 409 }),
      LEAVE,
    ],
  ] as const)('offers nothing after %s', async (_end, record, request, answer, buttons) => {
    serveRecord(record).endsAt(request, answer);
    renderWithProviders(<ParkingCards />, { runtime });
    await press(...buttons);

    const region = await iParked();
    await settle();
    expect(offer()).not.toBeInTheDocument();
    expect(region).not.toHaveAttribute('data-compact');
    expect(placeForShare(runtime.queryClient)).toBeNull();
  });

  it('offers nothing when the answer comes more than five minutes after the press, not even for a moment', async () => {
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    serveRecord().endsAt('complete', async () => {
      await answered;
      return HttpResponse.json({ ...RUNNING_RECORD, status: 'COMPLETED', endedAt: new Date().toISOString() });
    });
    renderWithProviders(<ParkingCards />, { runtime });
    await press(...LEAVE);
    vi.setSystemTime(Date.now() + 5 * 60_000);
    answer();

    await iParked();
    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalledWith('Parking session finished.'));
    expect(offer()).not.toBeInTheDocument();
    expect(placeForShare(runtime.queryClient)).toBeNull();
  });

  it('offers nothing to the account that signs in while the answer is on its way', async () => {
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    serveRecord().endsAt('complete', async () => {
      await answered;
      return HttpResponse.json({ ...RUNNING_RECORD, status: 'COMPLETED', endedAt: new Date().toISOString() });
    });
    renderWithProviders(<ParkingCards />, { runtime });
    await press(...LEAVE);
    signInNextAccount();
    answer();

    await iParked();
    await settle();
    expect(offer()).not.toBeInTheDocument();
    expect(placeForShare(runtime.queryClient)).toBeNull();
  });
});

describe('the offer to share the place just left', () => {
  beforeEach(() => {
    serveRecord(null);
  });

  it('opens the share form, and leaves no position in the address or the history of the browser', async () => {
    const { router } = renderWithProviders(
      <Routes>
        <Route path="/map" element={<ParkingCards />} />
        <Route path="/upload" element={<h1>Share form</h1>} />
      </Routes>,
      { runtime, initialEntries: ['/map'] },
    );
    await rememberPlace();
    await user.click(within(await screen.findByRole('group', { name: TITLE })).getByRole('button', { name: 'Share' }));

    expect(screen.getByRole('heading', { name: 'Share form' })).toBeInTheDocument();
    const { pathname, search, hash, state } = router.state.location;
    expect({ pathname, search, hash, state }).toEqual({
      pathname: '/upload',
      search: '',
      hash: '',
      state: { justLeft: true },
    });
    // The page that opens takes it from here.
    expect(placeForShare(runtime.queryClient)).toMatchObject(PLACE);
  });

  it('goes with "Close" for good, and the keyboard goes on at "I parked"', async () => {
    renderWithProviders(<ParkingCards />, { runtime });
    const region = await iParked();
    await rememberPlace();
    await user.click(within(await screen.findByRole('group', { name: TITLE })).getByRole('button', { name: 'Close' }));

    expect(region).toHaveFocus();
    await waitFor(() => expect(offer()).not.toBeInTheDocument());
    expect(region).toHaveFocus();
    expect(region).not.toHaveAttribute('data-compact');
    expect(placeForShare(runtime.queryClient)).toBeNull();
  });

  it('goes five minutes after the press on the button, with the focus that it has', async () => {
    renderWithProviders(<ParkingCards />, { runtime });
    const region = await iParked();
    await rememberPlace(60_000);
    act(() => within(offer()!).getByRole('button', { name: 'Share' }).focus());

    await act(() => vi.advanceTimersByTimeAsync(4 * 60_000 - 5_000));
    expect(offer()).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(20_000));

    expect(offer()).not.toBeInTheDocument();
    expect(region).toHaveFocus();
    expect(placeForShare(runtime.queryClient)).toBeNull();
  });

  it('goes by the clock when the device has slept, and leaves the focus where the driver is', async () => {
    renderWithProviders(
      <>
        <input aria-label="Search" />
        <ParkingCards />
      </>,
      { runtime },
    );
    await iParked();
    await rememberPlace();
    const search = screen.getByLabelText('Search');
    act(() => search.focus());
    vi.setSystemTime(Date.now() + 60 * 60_000);

    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(offer()).not.toBeInTheDocument();
    expect(search).toHaveFocus();
  });

  it('is not shown by a map that opens after its time, not even for a moment', async () => {
    await rememberPlace(4 * 60_000);
    vi.setSystemTime(Date.now() + 60_000);
    // Told of every offer that comes to the page, also of one that goes again at once.
    const onOffer = vi.fn();
    renderWithProviders(<PlaceJustLeft placeOpen={false} next={createRef()} onOffer={onOffer} />, { runtime });

    await waitFor(() => expect(placeForShare(runtime.queryClient)).toBeNull());
    await settle();
    expect(onOffer.mock.calls).toEqual([[false]]);
  });

  it('gives its room to the card of a place, and is there again after it', async () => {
    let setPlaceOpen!: (open: boolean) => void;
    function Stack() {
      const [placeOpen, set] = useState(false);
      setPlaceOpen = set;
      return <ParkingCards placeOpen={placeOpen} />;
    }
    renderWithProviders(<Stack />, { runtime });
    const region = await iParked();
    await rememberPlace();
    const card = screen.getByTestId('place-just-left');
    expect(card).not.toHaveClass('hidden');

    act(() => setPlaceOpen(true));
    // The class takes it off the screen and from screen readers; the tests load no style sheet.
    expect(card).toHaveClass('hidden');
    expect(region).toHaveAttribute('data-compact');

    act(() => setPlaceOpen(false));
    expect(card).not.toHaveClass('hidden');
    expect(offer()).toBe(card);
  });

  it('sends the keyboard past the offer while the card of a place hides it', async () => {
    serveRecord().endsAt('complete', { status: 'COMPLETED' });
    renderWithProviders(<ParkingCards placeOpen />, { runtime });
    await press(...LEAVE);

    const region = await iParked();
    await waitFor(() => expect(region).toHaveFocus());
    expect(screen.getByTestId('place-just-left')).toHaveClass('hidden');
  });

  it('is said by a screen reader when it comes later: its words change in a region that was there before', async () => {
    renderWithProviders(<ParkingCards />, { runtime });
    await iParked();
    const card = screen.getByTestId('place-just-left');
    // It takes no room, and stays on the page for screen readers.
    expect(card).toHaveClass('sr-only', { exact: true });
    const said = within(card).getByRole('status');
    expect(said).toBeEmptyDOMElement();

    await rememberPlace();
    expect(within(said).getByText(TITLE)).toBeInTheDocument();
    expect(
      within(said).getByText('If it is still free, take a photo; its location is already set.'),
    ).toBeInTheDocument();
    // The buttons are not part of the message.
    expect(within(said).queryByRole('button')).not.toBeInTheDocument();
  });

  it('is gone for good with the next parking record', async () => {
    renderWithProviders(<ParkingCards />, { runtime });
    await iParked();
    await rememberPlace();
    expect(offer()).toBeInTheDocument();

    const next = serveRecord();
    next.endsAt('cancel', { status: 'CANCELLED' });
    await act(() => runtime.queryClient.invalidateQueries());
    await press(...CANCEL);

    await iParked();
    await settle();
    expect(offer()).not.toBeInTheDocument();
  });

  it('is not there for the account that signs in next', async () => {
    renderWithProviders(<ParkingCards />, { runtime });
    await iParked();
    await rememberPlace();

    signInNextAccount();
    await iParked();
    await settle();
    expect(offer()).not.toBeInTheDocument();
    expect(placeForShare(runtime.queryClient)).toBeNull();
  });

  it('speaks Turkish', async () => {
    await withLocale('tr');
    renderWithProviders(<ParkingCards />, { runtime });
    await screen.findByRole('region', { name: 'Park oturumu başlat' });
    await rememberPlace();

    const card = screen.getByRole('group', { name: 'Ayrıldığınız park yerini paylaşın' });
    expect(card).toHaveAccessibleDescription('Yer hâlâ boşsa fotoğrafını çekin; konumu hazır.');
    expect(within(card).getAllByRole('button').map((button) => button.textContent)).toEqual(['Paylaş', 'Kapat']);
  });
});
