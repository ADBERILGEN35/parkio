import type { ParkingSessionResponse, PublicSpot } from '@parkio/types';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActiveParkingSessionDetails } from '@/components/parking/ActiveParkingSessionDetails';
import { parkingKeys } from '@/data/keys';
import { clearUserSessionQueries } from '@/data/sessionQueryCache';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { SpotDetailPage } from './SpotDetailPage';

// Leaflet needs real DOM sizing/canvas that jsdom lacks; the map is not under test here.
vi.mock('@/components/map/SpotMap', () => ({ SpotMap: () => <div data-testid="spot-map" /> }));

const SPOT_ID = '0b8f6c3a-0000-0000-0000-000000000001';
const spot: PublicSpot = {
  id: SPOT_ID,
  mediaId: '0b8f6c3a-0000-0000-0000-000000000002',
  latitude: 41.01,
  longitude: 29.02,
  addressText: 'Test Street 1',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
  createdAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
  viewerOwnsSpot: false,
  endReason: null,
};
/** The running record of a claim that can still be undone. */
const claim: ParkingSessionResponse = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  status: 'ACTIVE',
  parkingSource: 'COMMUNITY',
  startedAt: new Date(Date.now() - 60_000).toISOString(),
  endedAt: null,
  latitude: 41.01,
  longitude: 29.02,
  estimatedFee: null,
  lastConfirmedAt: new Date(Date.now() - 60_000).toISOString(),
  completionType: null,
  spotId: SPOT_ID,
  claimUndoableUntil: new Date(Date.now() + 4 * 60_000).toISOString(),
};
const undone: ParkingSessionResponse = {
  ...claim,
  status: 'CANCELLED',
  endedAt: new Date().toISOString(),
  completionType: 'MANUAL',
  claimUndoResult: 'SPOT_REOPENED',
  claimUndoableUntil: null,
};

let claims: number;

function serve(refusal: () => Response) {
  server.use(
    http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json(spot)),
    http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () =>
      HttpResponse.json({
        spotId: SPOT_ID,
        mediaId: spot.mediaId,
        accessUrl: 'https://signed.example/photo.jpg',
        expiresAt: '2026-06-11T10:05:00Z',
      }),
    ),
    http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () => {
      claims += 1;
      return refusal();
    }),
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
    http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
  );
}
const givenBack = () => HttpResponse.json(apiErrorBody('SPOT_ALREADY_GIVEN_BACK', 'Internal text'), { status: 409 });
const tooMany = () =>
  HttpResponse.json(apiErrorBody('CLAIM_LIMIT_REACHED', 'Internal text'), {
    status: 429,
    headers: { 'Retry-After': '2400' },
  });

function renderApp(start = `/spots/${SPOT_ID}`) {
  return renderWithProviders(
    <Routes>
      <Route path="/spots/:spotId" element={<SpotDetailPage />} />
      <Route path="/map" element={<ActiveParkingSessionDetails session={claim} onFocusCar={() => undefined} />} />
      <Route path="*" element={<h1>Another page</h1>} />
    </Routes>,
    { authRoles: ['USER'], initialEntries: [start] },
  );
}

const claimButton = () => screen.queryByRole('button', { name: 'I parked here' });
async function pressClaim() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'I parked here' }));
  await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));
}

beforeEach(() => {
  claims = 0;
  vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
  vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
});

describe('a claim that the server refuses (SA-1)', () => {
  it.each([
    ['en', /^You have claimed too many spots in a short time\. Wait 40 minutes before trying again\.$/],
    ['tr', /^Kısa sürede çok fazla yer aldınız\. 40 dakika bekleyip yeniden deneyin\.$/],
  ] as const)('says after too many claims how long to wait, and nothing else, in %s', async (locale, words) => {
    serve(tooMany);
    renderApp();
    await pressClaim();

    const alert = await screen.findByRole('alert');
    await act(() => withLocale(locale));
    expect(within(alert).getByText(words)).toBeInTheDocument();
    // An expected refusal: no code and no trace id to report.
    expect(within(alert).queryByText(/CLAIM_LIMIT_REACHED|trace-test/)).not.toBeInTheDocument();
    // The claim can be sent again once the time is over.
    expect(screen.getByRole('button', { name: locale === 'en' ? 'I parked here' : 'Buraya park ettim' })).toBeEnabled();
  });

  it('says once, for good and in place of the claim, that the spot was given back', async () => {
    serve(givenBack);
    const { router } = renderApp();
    await pressClaim();

    const said = await screen.findByText('You gave this spot back, so you cannot claim it again.');
    expect(claimButton()).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(toast.showError).not.toHaveBeenCalled();
    await waitFor(() => expect(said).toHaveFocus());
    // Somebody who cannot take it can still say whether it is free.
    expect(screen.getByRole('button', { name: 'Submit verification' })).toBeEnabled();

    // Nor is it offered on the next visit, which the server would refuse again.
    await act(() => router.navigate('/elsewhere'));
    await act(() => router.navigate(`/spots/${SPOT_ID}`));
    expect(await screen.findByText('You gave this spot back, so you cannot claim it again.')).toBeInTheDocument();
    expect(claimButton()).not.toBeInTheDocument();
    expect(claims).toBe(1);
  });

  describe('that is answered after the page was left', () => {
    async function claimAndLeave(refusal: () => Response) {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      serve(refusal);
      server.use(
        http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, async () => {
          await released;
          return refusal();
        }),
      );
      const app = renderApp();
      await pressClaim();
      await act(() => app.router.navigate('/elsewhere'));
      return { ...app, release };
    }

    it('does not offer it again on the next visit once it was given back', async () => {
      const { router, release } = await claimAndLeave(givenBack);
      release();
      await waitFor(() =>
        expect(toast.showError).toHaveBeenCalledExactlyOnceWith(
          'Test Street 1: Could not save that you parked here. You gave this spot back, so you cannot claim it again.',
        ),
      );

      await act(() => router.navigate(`/spots/${SPOT_ID}`));

      expect(await screen.findByText('You gave this spot back, so you cannot claim it again.')).toBeInTheDocument();
      expect(claimButton()).not.toBeInTheDocument();
    });

    // Pressed again after a lost answer, while the server is still at the first press.
    it('is not called a failure while the first press is still being worked on', async () => {
      const { release } = await claimAndLeave(() =>
        HttpResponse.json(apiErrorBody('IDEMPOTENCY_REQUEST_IN_PROGRESS', 'Internal text'), { status: 409 }),
      );
      release();

      await waitFor(() =>
        expect(toast.showError).toHaveBeenCalledExactlyOnceWith(
          'Test Street 1: We did not hear back, so it may have gone through all the same. Check before you try again.',
        ),
      );
    });

    it('reads the record that stands in its way', async () => {
      const { queryClient, release } = await claimAndLeave(() =>
        HttpResponse.json(apiErrorBody('ACTIVE_PARKING_SESSION_EXISTS', 'Internal text'), { status: 409 }),
      );
      server.use(http.get(`${API_BASE}/parking/sessions/active`, () => HttpResponse.json(claim)));
      release();

      await waitFor(() => expect(queryClient.getQueryData(parkingKeys.activeSession())).toEqual(claim));
    });
  });

  it('offers it again to the next account in this tab', async () => {
    serve(givenBack);
    const { queryClient, router, runtime } = renderApp();
    await pressClaim();
    await screen.findByText('You gave this spot back, so you cannot claim it again.');

    await act(async () => {
      await router.navigate('/elsewhere');
      runtime.authStore.getState().clearSession();
      await clearUserSessionQueries(queryClient);
      runtime.authStore.getState().setSession('other-access-token', {
        id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
        email: 'other@parkio.dev',
        status: 'ACTIVE',
        roles: ['USER'],
      });
    });
    await act(() => router.navigate(`/spots/${SPOT_ID}`));

    expect(await screen.findByRole('button', { name: 'I parked here' })).toBeInTheDocument();
  });

  it.each([
    ['ending the record', 'leave', () => HttpResponse.json(undone)],
    ['cancelling the record', 'cancel', () => HttpResponse.json(undone)],
    ['an end whose answer was lost', 'leave', () => HttpResponse.error()],
  ] as const)('does not offer a spot that was given back by %s', async (_, press, answer) => {
    serve(givenBack);
    server.use(
      http.post(`${API_BASE}/parking/sessions/${claim.id}/${press === 'leave' ? 'complete' : 'cancel'}`, answer),
      http.get(`${API_BASE}/parking/sessions/history`, () => HttpResponse.json({ items: [undone], nextCursor: null })),
    );
    const { router } = renderApp('/map');
    const user = userEvent.setup();
    await user.click(await screen.findByTestId(`active-parking-${press}`));
    await user.click(screen.getByTestId(`active-parking-confirm-${press}`));
    await waitFor(() =>
      expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith('Parking record cancelled. The spot is open again.'),
    );

    await act(() => router.navigate(`/spots/${SPOT_ID}`));

    expect(await screen.findByText('You gave this spot back, so you cannot claim it again.')).toBeInTheDocument();
    expect(claimButton()).not.toBeInTheDocument();
    expect(claims).toBe(0);
  });

  it('does not say that a spot was given back which stayed taken', async () => {
    serve(givenBack);
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json({ ...spot, status: 'FILLED' })),
      http.post(`${API_BASE}/parking/sessions/${claim.id}/cancel`, () =>
        HttpResponse.json({ ...undone, claimUndoResult: 'SPOT_STAYS_TAKEN' }),
      ),
    );
    const { router } = renderApp('/map');
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('active-parking-cancel'));
    await user.click(screen.getByTestId('active-parking-confirm-cancel'));
    await waitFor(() =>
      expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith('Parking record cancelled. The spot stays taken.'),
    );

    await act(() => router.navigate(`/spots/${SPOT_ID}`));

    expect(await screen.findByText(/^Status: Filled\./)).toBeInTheDocument();
    expect(screen.queryByText(/^You gave this spot back/)).not.toBeInTheDocument();
  });
});
