import { API_ERROR_CATALOGUE, type ParkingSessionResponse } from '@parkio/types';
import { useQuery } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, delay } from 'msw';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { parkingKeys } from '@/data/keys';
import { createClaimSpotMutationOptions } from '@/data/mutation-options/parking';
import * as toast from '@/lib/toast';
import * as telemetry from '@/services/spaTelemetry';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import {
  createTestAppRuntime,
  renderWithProviders as renderWithBaseProviders,
  signInAs,
  withLocale,
} from '@/test/utils';
import { ActiveParkingSessionDetails } from './ActiveParkingSessionDetails';
import * as openMaps from './openParkingMaps';
import * as shareLoc from './shareParkingLocation';

let runtime: WebAppRuntime;
const TEST_NOW = new Date('2026-07-25T22:00:00.000Z');

function renderCard(
  session: ParkingSessionResponse,
  onFocusCar = vi.fn(),
) {
  return {
    onFocusCar,
    ...renderWithBaseProviders(
      <ActiveParkingSessionDetails session={session} onFocusCar={onFocusCar} />,
      { runtime },
    ),
  };
}

const session: ParkingSessionResponse = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  status: 'ACTIVE',
  parkingSource: 'MANUAL',
  startedAt: '2026-07-25T10:00:00.000Z',
  endedAt: null,
  latitude: 38.42,
  longitude: 27.14,
  estimatedFee: null,
  lastConfirmedAt: '2026-07-25T10:00:00.000Z',
  completionType: null,
};

const completed: ParkingSessionResponse = {
  ...session,
  status: 'COMPLETED',
  endedAt: '2026-07-25T11:00:00.000Z',
  completionType: 'MANUAL',
};

const cancelled: ParkingSessionResponse = {
  ...session,
  status: 'CANCELLED',
  endedAt: '2026-07-25T11:00:00.000Z',
  completionType: 'MANUAL',
};

beforeEach(() => {
  // These lifecycle fixtures are intentionally 12h old unless a test overrides them.
  // Pin Date so the suite cannot drift into the 24h stale-confirmation state over time.
  vi.setSystemTime(TEST_NOW);
  runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
  vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
  vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
  vi.spyOn(toast, 'showInfo').mockImplementation(() => undefined);
  server.use(
    http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
      HttpResponse.json({
        confirmAfterMs: 86_400_000,
        reminder2AfterMs: 172_800_000,
        autoCompleteAfterMs: 259_200_000,
        confirmAfter: 'PT24H',
        reminder2After: 'PT48H',
        autoCompleteAfter: 'PT72H',
        remindersEnabled: true,
        autoCompleteEnabled: true,
      }),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ActiveParkingSessionDetails', () => {
  it('renders title/source/elapsed and Find my car uses shared focus without exposing ids/coords', async () => {
    const { onFocusCar } = renderCard(session);
    const user = userEvent.setup();

    expect(screen.getByTestId('active-parking-session-card')).toBeInTheDocument();
    expect(screen.getByText('Parked')).toBeInTheDocument();
    expect(screen.getByTestId('active-parking-source')).toHaveTextContent('Saved by you');
    expect(screen.getByTestId('active-parking-elapsed')).toHaveTextContent(/^Parked for \d+ (hr|min)/);
    expect(screen.queryByText(session.id)).not.toBeInTheDocument();
    expect(screen.queryByText(/38\.42/)).not.toBeInTheDocument();

    await user.click(screen.getByTestId('active-parking-find-my-car'));
    expect(onFocusCar).toHaveBeenCalledOnce();
  });

  it('opens maps through the safe helper and never embeds the session id', async () => {
    const spy = vi.spyOn(openMaps, 'openParkingLocationInMaps').mockReturnValue(true);
    renderCard(session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-open-maps'));
    expect(spy).toHaveBeenCalledWith(38.42, 27.14);
  });

  it('disables Open in Maps for invalid coordinates', () => {
    renderCard({ ...session, latitude: Number.NaN });
    expect(screen.getByTestId('active-parking-open-maps')).toBeDisabled();
    expect(screen.getByTestId('active-parking-share')).toBeDisabled();
  });

  it('shares via helper and toasts clipboard success', async () => {
    vi.spyOn(shareLoc, 'shareParkingLocation').mockResolvedValue({
      ok: true,
      method: 'clipboard',
    });
    renderCard(session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-share'));
    await waitFor(() => {
      expect(toast.showSuccess).toHaveBeenCalledWith('Map link copied to clipboard.');
    });
  });

  it('shows the map link to copy by hand when it can neither share nor copy (#811)', async () => {
    const copyByHand = vi.spyOn(toast, 'showErrorWithCopyableText').mockImplementation(() => undefined);
    vi.spyOn(shareLoc, 'shareParkingLocation').mockResolvedValue({
      ok: false,
      reason: 'unavailable',
      url: 'https://www.openstreetmap.org/?mlat=38.42&mlon=27.14#map=18/38.42/27.14',
    });
    renderCard(session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-share'));
    await waitFor(() => {
      expect(copyByHand).toHaveBeenCalledWith(
        "Couldn't share or copy the parked location. Copy this map link yourself:",
        'https://www.openstreetmap.org/?mlat=38.42&mlon=27.14#map=18/38.42/27.14',
      );
    });
    expect(toast.showError).not.toHaveBeenCalled();
  });

  it('does not toast an error when native share is cancelled', async () => {
    vi.spyOn(shareLoc, 'shareParkingLocation').mockResolvedValue({
      ok: false,
      reason: 'cancelled',
    });
    renderCard(session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-share'));
    await waitFor(() => {
      expect(shareLoc.shareParkingLocation).toHaveBeenCalled();
    });
    expect(toast.showError).not.toHaveBeenCalled();
  });

  it('opens inline completion confirmation and Keep session closes without mutating', async () => {
    let completeCalls = 0;
    server.use(
      http.post(`${API_BASE}/parking/sessions/${session.id}/complete`, () => {
        completeCalls += 1;
        return HttpResponse.json(completed);
      }),
    );
    renderCard(session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-leave'));
    expect(screen.getByTestId('active-parking-complete-confirm')).toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-cancel-confirm')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('active-parking-keep-session'));
    expect(screen.queryByTestId('active-parking-complete-confirm')).not.toBeInTheDocument();
    expect(completeCalls).toBe(0);
  });

  it.each([
    ['active-parking-leave', '2026-07-25T10:00:00.000Z'],
    ['active-parking-cancel', '2026-07-25T10:00:00.000Z'],
    ['active-parking-already-left', '2026-07-24T10:00:00.000Z'],
  ])('gives the keyboard back to %s when its question is closed (WM-19)', async (trigger, confirmedAt) => {
    renderCard({ ...session, startedAt: confirmedAt, lastConfirmedAt: confirmedAt });
    const user = userEvent.setup();

    (await screen.findByTestId(trigger)).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement));

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByTestId(trigger)).toHaveFocus());
  });

  it('completes exactly once and writes null into the active cache', async () => {
    let completeCalls = 0;
    server.use(
      http.post(`${API_BASE}/parking/sessions/${session.id}/complete`, async () => {
        completeCalls += 1;
        await delay(50);
        return HttpResponse.json(completed);
      }),
    );
    const { queryClient } = renderCard(session);
    queryClient.setQueryData(parkingKeys.activeSession(), session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-leave'));
    await user.click(screen.getByTestId('active-parking-confirm-leave'));
    await user.click(screen.getByTestId('active-parking-confirm-leave'));

    await waitFor(() => {
      expect(toast.showSuccess).toHaveBeenCalledWith('Parking session finished.');
    });
    expect(completeCalls).toBe(1);
    expect(queryClient.getQueryData(parkingKeys.activeSession())).toBeNull();
  });

  it('preserves active UI when complete unexpectedly returns ACTIVE', async () => {
    server.use(
      http.post(`${API_BASE}/parking/sessions/${session.id}/complete`, () =>
        HttpResponse.json(session),
      ),
    );
    const { queryClient } = renderCard(session);
    queryClient.setQueryData(parkingKeys.activeSession(), session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-leave'));
    await user.click(screen.getByTestId('active-parking-confirm-leave'));

    await waitFor(() => {
      expect(toast.showInfo).toHaveBeenCalledWith('Your parking session is still active.');
    });
    expect(queryClient.getQueryData(parkingKeys.activeSession())).toEqual(session);
    expect(screen.getByTestId('active-parking-session-card')).toBeInTheDocument();
  });

  it('reconciles a stale not-active conflict by clearing active state', async () => {
    server.use(
      http.post(`${API_BASE}/parking/sessions/${session.id}/complete`, () =>
        HttpResponse.json(apiErrorBody('PARKING_SESSION_NOT_ACTIVE', 'gone'), { status: 409 }),
      ),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );
    const { queryClient } = renderCard(session);
    queryClient.setQueryData(parkingKeys.activeSession(), session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-leave'));
    await user.click(screen.getByTestId('active-parking-confirm-leave'));

    await waitFor(() => {
      expect(toast.showInfo).toHaveBeenCalledWith('That parking session was already ended.');
    });
    expect(queryClient.getQueryData(parkingKeys.activeSession())).toBeNull();
  });

  it('refetches active state on ambiguous transport and clears when gone', async () => {
    // Force the mutation transport into NetworkError by aborting before response.
    server.use(
      http.post(`${API_BASE}/parking/sessions/${session.id}/complete`, () => {
        return HttpResponse.error();
      }),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );
    const { queryClient } = renderCard(session);
    queryClient.setQueryData(parkingKeys.activeSession(), session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-leave'));
    await user.click(screen.getByTestId('active-parking-confirm-leave'));

    await waitFor(() => {
      expect(toast.showSuccess).toHaveBeenCalledWith('Parking session finished.');
    });
    expect(queryClient.getQueryData(parkingKeys.activeSession())).toBeNull();
  });

  it('cancels with distinct confirmation and clears active state once', async () => {
    let cancelCalls = 0;
    server.use(
      http.post(`${API_BASE}/parking/sessions/${session.id}/cancel`, async () => {
        cancelCalls += 1;
        await delay(40);
        return HttpResponse.json(cancelled);
      }),
    );
    const { queryClient } = renderCard(session);
    queryClient.setQueryData(parkingKeys.activeSession(), session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-cancel'));
    expect(screen.getByTestId('active-parking-cancel-confirm')).toBeInTheDocument();
    expect(screen.getByText(/started this parking session by mistake/i)).toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-complete-confirm')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('active-parking-confirm-cancel'));
    await user.click(screen.getByTestId('active-parking-confirm-cancel'));

    await waitFor(() => {
      expect(toast.showSuccess).toHaveBeenCalledWith('Parking session cancelled.');
    });
    expect(cancelCalls).toBe(1);
    expect(queryClient.getQueryData(parkingKeys.activeSession())).toBeNull();
  });

  it('keeps one confirmation open and hides the sibling terminal CTA', async () => {
    renderCard(session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-leave'));
    expect(screen.getByTestId('active-parking-complete-confirm')).toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-cancel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-open-maps')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('active-parking-keep-session'));
    expect(screen.queryByTestId('active-parking-complete-confirm')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('active-parking-cancel'));
    expect(screen.getByTestId('active-parking-cancel-confirm')).toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-leave')).not.toBeInTheDocument();
  });

  it('disables Find my car when coordinates are unusable', () => {
    renderCard({ ...session, latitude: Number.NaN });
    expect(screen.getByTestId('active-parking-find-my-car')).toBeDisabled();
    expect(screen.getByTestId('active-parking-open-maps')).toBeDisabled();
    expect(screen.getByTestId('active-parking-share')).toBeDisabled();
  });

  it('resets confirmation when the session id changes', async () => {
    function Harness() {
      const [id, setId] = useState(session.id);
      return (
        <>
          <button
            type="button"
            data-testid="swap-session-id"
            onClick={() => setId('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')}
          >
            swap
          </button>
          <ActiveParkingSessionDetails
            session={{ ...session, id }}
            onFocusCar={vi.fn()}
          />
        </>
      );
    }

    renderWithBaseProviders(<Harness />, { runtime });
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-leave'));
    expect(screen.getByTestId('active-parking-complete-confirm')).toBeInTheDocument();

    await user.click(screen.getByTestId('swap-session-id'));

    expect(screen.queryByTestId('active-parking-complete-confirm')).not.toBeInTheDocument();
    expect(screen.getByTestId('active-parking-leave')).toBeInTheDocument();
  });

  it('supports the same action lifecycle for COMMUNITY sessions', async () => {
    server.use(
      http.post(`${API_BASE}/parking/sessions/${session.id}/complete`, () =>
        HttpResponse.json(completed),
      ),
    );
    const community = { ...session, parkingSource: 'COMMUNITY' as const };
    const { queryClient } = renderCard(community);
    queryClient.setQueryData(parkingKeys.activeSession(), community);
    const user = userEvent.setup();

    expect(screen.getByTestId('active-parking-source')).toHaveTextContent('From a claimed spot');
    await user.click(screen.getByTestId('active-parking-leave'));
    await user.click(screen.getByTestId('active-parking-confirm-leave'));

    await waitFor(() => {
      expect(toast.showSuccess).toHaveBeenCalledWith('Parking session finished.');
    });
  });

  it('keeps the ways to the car next to the 24 h question; leaving and cancelling wait for the answer (D-P17)', async () => {
    const stale = {
      ...session,
      startedAt: '2026-07-20T10:00:00.000Z',
      lastConfirmedAt: '2026-07-20T10:00:00.000Z',
    };
    const maps = vi.spyOn(openMaps, 'openParkingLocationInMaps').mockReturnValue(true);
    const share = vi.spyOn(shareLoc, 'shareParkingLocation').mockResolvedValue({ ok: true, method: 'clipboard' });
    const { onFocusCar } = renderCard(stale);
    const user = userEvent.setup();

    const question = await screen.findByRole('group', { name: 'Is your vehicle still parked here?' });
    expect(question).toContainElement(screen.getByTestId('active-parking-still-parked'));
    expect(question).toContainElement(screen.getByTestId('active-parking-already-left'));
    // The question does not take the focus, nor keep it.
    expect(document.body).toHaveFocus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('active-parking-find-my-car'));
    expect(onFocusCar).toHaveBeenCalledOnce();
    await user.click(screen.getByTestId('active-parking-open-maps'));
    expect(maps).toHaveBeenCalledWith(38.42, 27.14);
    await user.click(screen.getByTestId('active-parking-share'));
    expect(share).toHaveBeenCalledOnce();

    expect(screen.queryByTestId('active-parking-leave')).not.toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-cancel')).not.toBeInTheDocument();
  });

  it('asks the 24h question until it is answered', async () => {
    const stale = {
      ...session,
      startedAt: '2026-07-20T10:00:00.000Z',
      lastConfirmedAt: '2026-07-20T10:00:00.000Z',
    };
    const confirmed = {
      ...stale,
      lastConfirmedAt: '2026-07-25T18:00:00.000Z',
    };
    server.use(
      http.post(`${API_BASE}/parking/sessions/${stale.id}/confirm-active`, () =>
        HttpResponse.json(confirmed),
      ),
    );

    function Harness({ onFocus }: { onFocus: () => void }) {
      const live = useQuery({
        queryKey: parkingKeys.activeSession(),
        queryFn: async () => stale,
        initialData: stale,
      }).data;
      if (!live || live.status !== 'ACTIVE') return null;
      return <ActiveParkingSessionDetails session={live} onFocusCar={onFocus} />;
    }

    const onFocusCar = vi.fn();
    const { queryClient } = renderWithBaseProviders(<Harness onFocus={onFocusCar} />, { runtime });
    queryClient.setQueryData(parkingKeys.sessionLifecycleConfig(), {
      confirmAfterMs: 86_400_000,
      reminder2AfterMs: 172_800_000,
      autoCompleteAfterMs: 259_200_000,
      confirmAfter: 'PT24H',
      reminder2After: 'PT48H',
      autoCompleteAfter: 'PT72H',
      remindersEnabled: true,
      autoCompleteEnabled: true,
    });
    const user = userEvent.setup();

    expect(await screen.findByTestId('active-parking-stale-confirm')).toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-leave')).not.toBeInTheDocument();
    expect(screen.getByText('Is your vehicle still parked here?')).toBeInTheDocument();

    await user.click(screen.getByTestId('active-parking-still-parked'));

    await waitFor(() => {
      expect(toast.showSuccess).toHaveBeenCalledWith(
        'Thanks — your parking session stays active.',
      );
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(parkingKeys.activeSession())).toEqual(confirmed);
    });
    expect(await screen.findByTestId('active-parking-leave')).toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-stale-confirm')).not.toBeInTheDocument();
    // The question took the pressed button with it.
    expect(screen.getByTestId('active-parking-find-my-car')).toHaveFocus();
    await user.click(screen.getByTestId('active-parking-find-my-car'));
    expect(onFocusCar).toHaveBeenCalledOnce();
  });

  // The parking history keeps the place of an ended session, with "Open in maps" and "Share" (AY-11).
  it.each([
    ['en', 'Leave parking?', 'The session will be completed. This cannot be undone.'],
    ['tr', 'Park yerinden ayrılıyor musunuz?', 'Oturum tamamlanacak. Bu işlem geri alınamaz.'],
  ] as const)('warns only of what ending a forgotten session really does (%s)', async (locale, title, warning) => {
    await withLocale(locale);
    const confirmedAt = '2026-07-20T10:00:00.000Z';
    renderCard({ ...session, startedAt: confirmedAt, lastConfirmedAt: confirmedAt });

    await userEvent.setup().click(await screen.findByTestId('active-parking-already-left'));

    expect(await screen.findByRole('dialog', { name: title })).toHaveAccessibleDescription(warning);
  });

  it('asks for a second confirmation before completing after I already left', async () => {
    const stale = {
      ...session,
      startedAt: '2026-07-20T10:00:00.000Z',
      lastConfirmedAt: '2026-07-20T10:00:00.000Z',
    };
    server.use(
      http.post(`${API_BASE}/parking/sessions/${stale.id}/complete`, () =>
        HttpResponse.json({
          ...completed,
          startedAt: stale.startedAt,
          lastConfirmedAt: stale.lastConfirmedAt,
        }),
      ),
    );
    const { queryClient } = renderCard(stale);
    queryClient.setQueryData(parkingKeys.activeSession(), stale);
    queryClient.setQueryData(parkingKeys.sessionLifecycleConfig(), {
      confirmAfterMs: 86_400_000,
      reminder2AfterMs: 172_800_000,
      autoCompleteAfterMs: 259_200_000,
      confirmAfter: 'PT24H',
      reminder2After: 'PT48H',
      autoCompleteAfter: 'PT72H',
      remindersEnabled: true,
      autoCompleteEnabled: true,
    });
    const user = userEvent.setup();

    expect(await screen.findByTestId('active-parking-stale-confirm')).toBeInTheDocument();
    await user.click(screen.getByTestId('active-parking-already-left'));
    expect(await screen.findByTestId('active-parking-stale-leave-confirm')).toBeInTheDocument();
    expect(screen.getByText('Leave parking?')).toBeInTheDocument();
    expect(toast.showSuccess).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('active-parking-confirm-stale-leave'));

    await waitFor(() => {
      expect(toast.showSuccess).toHaveBeenCalledWith('Parking session finished.');
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(parkingKeys.activeSession())).toBeNull();
    });
  });

  it('keeps the leave confirmation, busy, while leaving a stale session completes', async () => {
    const stale = {
      ...session,
      startedAt: '2026-07-20T10:00:00.000Z',
      lastConfirmedAt: '2026-07-20T10:00:00.000Z',
    };
    let answer: () => void = () => undefined;
    let requests = 0;
    server.use(
      http.post(`${API_BASE}/parking/sessions/${stale.id}/complete`, async () => {
        requests += 1;
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        return HttpResponse.json({ ...completed, startedAt: stale.startedAt, lastConfirmedAt: stale.lastConfirmedAt });
      }),
    );
    const { queryClient } = renderCard(stale);
    queryClient.setQueryData(parkingKeys.activeSession(), stale);
    queryClient.setQueryData(parkingKeys.sessionLifecycleConfig(), {
      confirmAfterMs: 86_400_000,
      reminder2AfterMs: 172_800_000,
      autoCompleteAfterMs: 259_200_000,
      confirmAfter: 'PT24H',
      reminder2After: 'PT48H',
      autoCompleteAfter: 'PT72H',
      remindersEnabled: true,
      autoCompleteEnabled: true,
    });
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('active-parking-already-left'));
    await user.click(await screen.findByTestId('active-parking-confirm-stale-leave'));

    // While the request runs the card does not flip back to "still parked here?".
    await waitFor(() =>
      expect(screen.getByTestId('active-parking-confirm-stale-leave')).toHaveAttribute('aria-busy', 'true'),
    );
    // A second press sends nothing: there is one answer to give below.
    await user.click(screen.getByTestId('active-parking-confirm-stale-leave'));
    expect(requests).toBe(1);
    expect(screen.getByTestId('active-parking-stale-leave-confirm')).toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-stale-confirm')).not.toBeInTheDocument();

    answer();
    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalledWith('Parking session finished.'));
  });
});

/**
 * #674: the gateway answers a rate-limited call with RATE_LIMITED and English text, on every route
 * (RateLimitedResponseGlobalFilter, #733). The toasts take the shared catalogue's message.
 */
describe('ActiveParkingSessionDetails for a claimed spot (D-H3)', () => {
  const SPOT_ID = '0b8f6c3a-0000-0000-0000-000000000001';
  const claim: ParkingSessionResponse = {
    ...session,
    parkingSource: 'COMMUNITY',
    startedAt: '2026-07-25T21:58:00.000Z',
    lastConfirmedAt: '2026-07-25T21:58:00.000Z',
    spotId: SPOT_ID,
    claimUndoableUntil: '2026-07-25T22:03:00.000Z',
  };
  const undoUntil = /^Marked it by mistake\? Cancel before .+ and the spot opens again\.$/;

  function useCancelAnswer(claimUndoResult: ParkingSessionResponse['claimUndoResult']) {
    server.use(
      http.post(`${API_BASE}/parking/sessions/${claim.id}/cancel`, () =>
        HttpResponse.json({ ...claim, status: 'CANCELLED', endedAt: '2026-07-25T22:00:00.000Z', claimUndoResult }),
      ),
    );
  }

  it('says until when cancelling reopens the spot, asks accordingly, and says that it did', async () => {
    useCancelAnswer('SPOT_REOPENED');
    renderCard(claim);
    const user = userEvent.setup();

    expect(screen.getByText(undoUntil)).toBeInTheDocument();
    await user.click(screen.getByTestId('active-parking-cancel'));
    expect(screen.getByTestId('active-parking-cancel-confirm')).toHaveAccessibleName(
      /the spot opens again for other drivers and the points given for this parking are taken back\.$/,
    );
    await user.click(screen.getByTestId('active-parking-confirm-cancel'));

    await waitFor(() =>
      expect(toast.showSuccess).toHaveBeenCalledWith('Parking record cancelled. The spot is open again.'),
    );
  });

  describe('and is left (SA-1)', () => {
    const plainQuestion = 'This marks your parking session as finished. You can start a new one anytime.';
    const undoQuestion =
      'Confirm that you have left the parking spot. If you end it now, the spot opens again for other drivers and the points given for this parking are taken back.';

    /** What the server makes of leaving: inside the undo window it cancels the record. */
    function useLeaveAnswer(answer: Partial<ParkingSessionResponse>) {
      server.use(
        http.post(`${API_BASE}/parking/sessions/${claim.id}/complete`, () =>
          HttpResponse.json({
            ...claim,
            endedAt: '2026-07-25T22:00:00.000Z',
            completionType: 'MANUAL',
            claimUndoableUntil: null,
            ...answer,
          }),
        ),
      );
    }
    async function leave() {
      const user = userEvent.setup();
      await user.click(screen.getByTestId('active-parking-leave'));
      const question = screen.getByTestId('active-parking-complete-confirm');
      const asked = question.textContent;
      await user.click(screen.getByTestId('active-parking-confirm-leave'));
      return asked;
    }

    it.each([
      ['SPOT_REOPENED', 'Parking record cancelled. The spot is open again.'],
      ['SPOT_STAYS_TAKEN', 'Parking record cancelled. The spot stays taken.'],
    ] as const)('says first that the undo time still runs, then what it did: %s', async (claimUndoResult, words) => {
      const track = vi.spyOn(telemetry, 'trackParkingSessionEnded');
      useLeaveAnswer({ status: 'CANCELLED', claimUndoResult });
      renderCard(claim);

      expect(await leave()).toContain(undoQuestion);

      await waitFor(() => expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith(words));
      expect(track).toHaveBeenCalledExactlyOnceWith('cancelled');
    });

    it('asks and ends as any other record once the undo time is over', async () => {
      const track = vi.spyOn(telemetry, 'trackParkingSessionEnded');
      useLeaveAnswer({ status: 'COMPLETED', claimUndoResult: null });
      vi.setSystemTime(new Date('2026-07-25T22:03:00.000Z'));
      renderCard(claim);

      const asked = await leave();
      expect(asked).toContain(plainQuestion);
      expect(asked).not.toContain('opens again');

      await waitFor(() => expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith('Parking session finished.'));
      expect(track).toHaveBeenCalledExactlyOnceWith('completed');
    });

    // This clock is behind the server's, for which the undo time is over.
    const TOO_LATE = 'Parking session finished. The time to undo was over, so the spot stays taken.';

    it('takes back what it said before when the undo time was over after all', async () => {
      useLeaveAnswer({ status: 'COMPLETED', claimUndoResult: null });
      renderCard(claim);

      expect(await leave()).toContain(undoQuestion);

      await waitFor(() => expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith(TOO_LATE));
    });

    it('takes it back also when only the history tells how the record ended', async () => {
      server.use(
        http.post(`${API_BASE}/parking/sessions/${claim.id}/complete`, () => HttpResponse.error()),
        http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
        http.get(`${API_BASE}/parking/sessions/history`, () =>
          HttpResponse.json({ items: [{ ...claim, status: 'COMPLETED', claimUndoResult: null }], nextCursor: null }),
        ),
      );
      renderCard(claim);
      await leave();

      await waitFor(() => expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith(TOO_LATE));
    });

    it('takes it back in Turkish', async () => {
      await withLocale('tr');
      useLeaveAnswer({ status: 'COMPLETED', claimUndoResult: null });
      renderCard(claim);
      await leave();

      await waitFor(() =>
        expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith(
          'Park oturumu tamamlandı. Geri alma süresi dolduğu için park yeri dolu kaldı.',
        ),
      );
    });

    it('says only that it ended when nobody can say what became of the claim', async () => {
      server.use(
        http.post(`${API_BASE}/parking/sessions/${claim.id}/complete`, () => HttpResponse.error()),
        http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
        http.get(`${API_BASE}/parking/sessions/history`, () => HttpResponse.error()),
      );
      renderCard(claim);
      await leave();

      await waitFor(() =>
        expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith('Your parking session has ended.'),
      );
    });

    it('asks in Turkish', async () => {
      await withLocale('tr');
      useLeaveAnswer({ status: 'CANCELLED', claimUndoResult: 'SPOT_REOPENED' });
      renderCard(claim);

      expect(await leave()).toContain(
        'Park yerinden ayrıldığınızı onaylayın. Şimdi bitirirseniz park yeri diğer sürücüler için yeniden açılır ve bu park için verilen puanlar geri alınır.',
      );

      await waitFor(() =>
        expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith(
          'Park kaydı iptal edildi. Park yeri yeniden açıldı.',
        ),
      );
    });
  });

  it('stops offering the undo when its time is over', async () => {
    useCancelAnswer('SPOT_STAYS_TAKEN');
    vi.setSystemTime(new Date('2026-07-25T22:03:00.000Z'));
    renderCard(claim);
    const user = userEvent.setup();

    expect(screen.queryByText(undoUntil)).not.toBeInTheDocument();
    await user.click(screen.getByTestId('active-parking-cancel'));
    expect(screen.getByTestId('active-parking-cancel-confirm')).toHaveAccessibleName(
      /the spot stays taken and does not open again\.$/,
    );
    await user.click(screen.getByTestId('active-parking-confirm-cancel'));

    await waitFor(() =>
      expect(toast.showSuccess).toHaveBeenCalledWith('Parking record cancelled. The spot stays taken.'),
    );
  });

  it('finds out what a cancel did when its answer was lost', async () => {
    let historySize: string | null = null;
    server.use(
      http.post(`${API_BASE}/parking/sessions/${claim.id}/cancel`, () => HttpResponse.error()),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${API_BASE}/parking/sessions/history`, ({ request }) => {
        historySize = new URL(request.url).searchParams.get('size');
        return HttpResponse.json({
          items: [{ ...claim, status: 'CANCELLED', claimUndoResult: 'SPOT_REOPENED' }],
          nextCursor: null,
        });
      }),
    );
    const { queryClient } = renderCard(claim);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-cancel'));
    await user.click(screen.getByTestId('active-parking-confirm-cancel'));

    await waitFor(() =>
      expect(toast.showSuccess).toHaveBeenCalledWith('Parking record cancelled. The spot is open again.'),
    );
    expect(historySize).toBe('5');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.spot(SPOT_ID) });
  });

  it('says only that the record was cancelled when the history cannot be read either', async () => {
    server.use(
      http.post(`${API_BASE}/parking/sessions/${claim.id}/cancel`, () => HttpResponse.error()),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${API_BASE}/parking/sessions/history`, () => HttpResponse.error()),
    );
    renderCard(claim);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-cancel'));
    await user.click(screen.getByTestId('active-parking-confirm-cancel'));

    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalledWith('Parking session cancelled.'));
  });

  it.each([
    ['its answer was lost', () => HttpResponse.error(), 'showSuccess'],
    ['the record could not be read either', () => HttpResponse.error(), 'showInfo', () => HttpResponse.error()],
    [
      'the server failed after it',
      () => HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'boom'), { status: 500 }),
      'showError',
    ],
    [
      'it had ended elsewhere',
      () => HttpResponse.json(apiErrorBody('PARKING_SESSION_NOT_ACTIVE', 'gone'), { status: 409 }),
      'showInfo',
    ],
  ] as const)('claims the spot anew after a cancel when %s (RVW-3)', async (_, cancelAnswer, message, activeAnswer = () => new HttpResponse(null, { status: 204 })) => {
    const keys: Array<string | null> = [];
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, ({ request }) => {
        keys.push(request.headers.get('Idempotency-Key'));
        return HttpResponse.error();
      }),
      http.post(`${API_BASE}/parking/sessions/${claim.id}/cancel`, cancelAnswer),
      http.get(`${API_BASE}/parking/sessions/active`, activeAnswer),
      http.get(`${API_BASE}/parking/sessions/history`, () => HttpResponse.error()),
    );
    const { mutationFn } = createClaimSpotMutationOptions(runtime.sdk, runtime.queryClient, SPOT_ID);
    await expect(mutationFn()).rejects.toThrow();
    renderCard(claim);
    const user = userEvent.setup();

    await user.click(screen.getByTestId('active-parking-cancel'));
    await user.click(screen.getByTestId('active-parking-confirm-cancel'));
    await waitFor(() => expect(toast[message]).toHaveBeenCalled());
    await expect(mutationFn()).rejects.toThrow();

    expect(keys[0]).toBeTruthy();
    expect(keys.at(-1)).not.toBe(keys[0]);
  });
});

describe('ActiveParkingSessionDetails error toasts', () => {
  const backendText = 'Too many requests. Try again later.';
  const rateLimited = () =>
    HttpResponse.json(apiErrorBody('RATE_LIMITED', backendText), { status: 429 });

  it.each([
    ['complete', 'active-parking-leave', 'active-parking-confirm-leave'],
    ['cancel', 'active-parking-cancel', 'active-parking-confirm-cancel'],
  ] as const)('toasts a rate-limited %s from the error catalogue, never the backend text', async (op, open, confirm) => {
    await withLocale('tr');
    server.use(http.post(`${API_BASE}/parking/sessions/${session.id}/${op}`, rateLimited));
    renderCard(session);
    const user = userEvent.setup();

    await user.click(screen.getByTestId(open));
    await user.click(screen.getByTestId(confirm));

    await waitFor(() => {
      expect(toast.showError).toHaveBeenCalledWith(API_ERROR_CATALOGUE.RATE_LIMITED.tr);
    });
    expect(toast.showError).not.toHaveBeenCalledWith(backendText);
  });

  it('toasts a rate-limited "still parked" confirmation from the error catalogue, never the backend text', async () => {
    await withLocale('tr');
    const stale = {
      ...session,
      startedAt: '2026-07-20T10:00:00.000Z',
      lastConfirmedAt: '2026-07-20T10:00:00.000Z',
    };
    server.use(http.post(`${API_BASE}/parking/sessions/${stale.id}/confirm-active`, rateLimited));
    const { queryClient } = renderCard(stale);
    queryClient.setQueryData(parkingKeys.sessionLifecycleConfig(), {
      confirmAfterMs: 86_400_000,
      reminder2AfterMs: 172_800_000,
      autoCompleteAfterMs: 259_200_000,
      confirmAfter: 'PT24H',
      reminder2After: 'PT48H',
      autoCompleteAfter: 'PT72H',
      remindersEnabled: true,
      autoCompleteEnabled: true,
    });
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('active-parking-still-parked'));

    await waitFor(() => {
      expect(toast.showError).toHaveBeenCalledWith(API_ERROR_CATALOGUE.RATE_LIMITED.tr);
    });
    expect(toast.showError).not.toHaveBeenCalledWith(backendText);
  });
});
