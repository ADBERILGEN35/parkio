import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { parkingKeys } from '@/data/keys';
import * as toast from '@/lib/toast';
import { focusWhenReady } from '@/pages/profile/focusWhenReady';
import { ParkingCards } from '@/test/ParkingCards';
import { CLAIMED_RECORD, RECORD_NOW, RUNNING_RECORD, YESTERDAYS_RECORD, serveRecord } from '@/test/parkingRecord';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs } from '@/test/utils';
// The cards load it on demand. Loaded with the tests, it is there when the first of them waits for it.
import './parkingOnDemand';

let runtime: WebAppRuntime;

beforeEach(() => {
  vi.setSystemTime(RECORD_NOW);
  runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
  for (const say of ['showSuccess', 'showError', 'showInfo'] as const) {
    vi.spyOn(toast, say).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  // Ends a wait that the test has left: it would take the focus for the next one.
  focusWhenReady(() => null);
  vi.useRealTimers();
});

const LEAVE = ['active-parking-leave', 'active-parking-confirm-leave'];
const CANCEL = ['active-parking-cancel', 'active-parking-confirm-cancel'];
const HAD_LEFT = ['active-parking-already-left', 'active-parking-confirm-stale-leave'];
const STILL_PARKED = ['active-parking-still-parked'];

const lost = () => HttpResponse.error();
const endedElsewhere = () =>
  HttpResponse.json(apiErrorBody('PARKING_SESSION_NOT_ACTIVE', 'not active'), { status: 409 });

async function press(...testIds: string[]) {
  const user = userEvent.setup();
  for (const testId of testIds) await user.click(await screen.findByTestId(testId));
}

const iParked = () => screen.findByRole('region', { name: 'Start parking session' });

/** It had ended elsewhere, and what the driver has now cannot be read. */
const endedElsewhereAndOffline = () => {
  server.use(http.get(`${API_BASE}/parking/sessions/active`, () => HttpResponse.error()));
  return endedElsewhere();
};

describe('the keyboard when the card of a parking record goes away', () => {
  it.each([
    ['leaving gave a claimed spot back', CLAIMED_RECORD, 'complete', { status: 'CANCELLED', claimUndoResult: 'SPOT_REOPENED' }, LEAVE],
    ['a cancel', RUNNING_RECORD, 'cancel', { status: 'CANCELLED' }, CANCEL],
    ['"I already left"', YESTERDAYS_RECORD, 'complete', { status: 'COMPLETED' }, HAD_LEFT],
    ['a cancel whose answer was lost', RUNNING_RECORD, 'cancel', lost, CANCEL],
    ['a cancel of a record that had ended elsewhere', RUNNING_RECORD, 'cancel', endedElsewhere, CANCEL],
    ['the same when the record cannot be read again', RUNNING_RECORD, 'cancel', endedElsewhereAndOffline, CANCEL],
    ['"Still parked" for a record that had ended', YESTERDAYS_RECORD, 'confirm-active', endedElsewhere, STILL_PARKED],
    ['"Still parked" when the answer is the ended record', YESTERDAYS_RECORD, 'confirm-active', { status: 'COMPLETED' }, STILL_PARKED],
  ] as const)('goes on at "I parked" after %s', async (_end, record, request, answer, buttons) => {
    serveRecord(record).endsAt(request, answer);
    renderWithProviders(<ParkingCards />, { runtime });
    await press(...buttons);

    const next = await iParked();
    await waitFor(() => expect(next).toHaveFocus());
    // Not its button: Enter once more would start a new record.
    expect(screen.getByTestId('park-here-cta')).not.toHaveFocus();
  });

  it('goes on at the offer to share the place, however early the next frame comes', async () => {
    // As often as a browser can draw: also between "I parked" and an offer that came after it.
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) => window.setTimeout(frame, 0));
    serveRecord().endsAt('complete', { status: 'COMPLETED' });
    renderWithProviders(<ParkingCards />, { runtime });
    await press(...LEAVE);

    await waitFor(() => expect(screen.getByRole('group', { name: 'Share the spot you just left' })).toHaveFocus());
  });

  it('stays there when a reading that was asked for before the end is answered after it', async () => {
    serveRecord().endsAt('complete', { status: 'COMPLETED' });
    renderWithProviders(<ParkingCards />, { runtime });
    await screen.findByTestId(LEAVE[0]!);
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.get(
        `${API_BASE}/parking/sessions/active`,
        async () => {
          await answered;
          return HttpResponse.json(RUNNING_RECORD);
        },
        { once: true },
      ),
    );
    void runtime.queryClient.invalidateQueries({ queryKey: parkingKeys.activeSession() });
    await press(...LEAVE);
    const offer = await screen.findByRole('group', { name: 'Share the spot you just left' });
    await waitFor(() => expect(offer).toHaveFocus());

    answer();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(offer).toHaveFocus();
    expect(screen.queryByTestId('active-parking-session-card')).not.toBeInTheDocument();
  });

  it('stays where the driver has gone in the meantime', async () => {
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    serveRecord().endsAt('cancel', async () => {
      await answered;
      return HttpResponse.json({ ...RUNNING_RECORD, status: 'CANCELLED', endedAt: RECORD_NOW.toISOString() });
    });
    renderWithProviders(
      <>
        <input aria-label="Search" />
        <ParkingCards />
      </>,
      { runtime },
    );
    await press(...CANCEL);
    const search = screen.getByLabelText('Search');
    act(() => search.focus());
    answer();

    await iParked();
    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalled());
    // Longer than the wait for a lost focus.
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
    expect(search).toHaveFocus();
  });
});
