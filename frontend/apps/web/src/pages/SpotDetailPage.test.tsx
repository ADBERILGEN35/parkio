import type { PublicSpot, Spot } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { parkingKeys } from '@/data/keys';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { SpotDetailPage } from './SpotDetailPage';

// Leaflet needs real DOM sizing/canvas that jsdom lacks; the map is not under test here.
vi.mock('@/components/map/SpotMap', () => ({
  SpotMap: () => null,
}));

const SPOT_ID = '0b8f6c3a-0000-0000-0000-000000000001';

const spot: PublicSpot = {
  id: SPOT_ID,
  mediaId: '0b8f6c3a-0000-0000-0000-000000000002',
  latitude: 41.01,
  longitude: 29.02,
  addressText: 'Test Street 1',
  description: 'Near the corner',
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  expiresAt: '2026-06-11T12:00:00Z',
  createdAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
};

/** The viewer's own spots (`/parking/my-spots`): by default, none — the spot is someone else's. */
function useMySpots(mySpots: Spot[] = []) {
  let calls = 0;
  server.use(
    http.get(`${API_BASE}/parking/my-spots`, () => {
      calls += 1;
      return HttpResponse.json(mySpots);
    }),
  );
  return { calls: () => calls };
}

function ownSpot(publicSpot: PublicSpot): Spot {
  return {
    ...publicSpot,
    ownerUserId: '0b8f6c3a-0000-0000-0000-0000000000aa',
    confidenceScore: 50,
    verificationCount: 0,
    filledReportCount: 0,
  };
}

function useSpotHandlers() {
  useMySpots();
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
  );
}

const spotGone = () =>
  HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Spot not found'), { status: 404 });

/** The first read of the spot answers `first`; each later one the next of `later` (the last repeats). */
function useSpotReads(first: () => PublicSpot, ...later: Array<() => Response>) {
  let reads = 0;
  useSpotHandlers();
  server.use(
    http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => {
      reads += 1;
      return reads === 1 ? HttpResponse.json(first()) : later[Math.min(reads - 2, later.length - 1)]();
    }),
  );
}

function renderSpotDetail() {
  return renderWithProviders(
    <Routes>
      <Route path="/spots/:spotId" element={<SpotDetailPage />} />
    </Routes>,
    { authRoles: ['USER'], initialEntries: [`/spots/${SPOT_ID}`] },
  );
}

describe('SpotDetailPage', () => {
  it('shows a friendly message when the spot is not found', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () =>
        HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Spot not found'), { status: 404 }),
      ),
    );

    renderSpotDetail();

    expect(
      await screen.findByRole('heading', { name: 'Spot not found' }),
    ).toBeInTheDocument();
  });

  it('shows the friendly duplicate message on 409 ALREADY_VERIFIED', async () => {
    useSpotHandlers();
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/verify`, () =>
        HttpResponse.json(apiErrorBody('ALREADY_VERIFIED', 'Already verified'), { status: 409 }),
      ),
    );

    renderSpotDetail();
    const user = userEvent.setup();

    await user.selectOptions(
      await screen.findByLabelText(/Verify — what did you observe/),
      'AVAILABLE',
    );
    await user.click(screen.getByRole('button', { name: 'Submit verification' }));

    expect(await screen.findByText('You have already verified this spot.')).toBeInTheDocument();
    expect(screen.getByText('Code: ALREADY_VERIFIED')).toBeInTheDocument();
  });

  it('tells the owner they cannot verify or claim their own spot instead of offering the form (#810)', async () => {
    useSpotHandlers();
    const mySpots = useMySpots([ownSpot(spot)]);
    let verifyCalls = 0;
    let claimCalls = 0;
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/verify`, () => {
        verifyCalls += 1;
        return HttpResponse.json(apiErrorBody('OWNER_CANNOT_VERIFY', 'Owner cannot verify'), {
          status: 403,
        });
      }),
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () => {
        claimCalls += 1;
        return HttpResponse.json(apiErrorBody('OWNER_CANNOT_CLAIM', 'Owner cannot claim'), {
          status: 403,
        });
      }),
    );

    renderSpotDetail();

    expect(await screen.findByText('You shared this spot')).toBeInTheDocument();
    expect(
      screen.getByText('You cannot verify or claim a spot you shared. Other drivers do that.'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/Verify — what did you observe/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit verification' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'I parked here' })).not.toBeInTheDocument();
    // Reporting is not an owner restriction; it stays available.
    expect(screen.getByRole('button', { name: 'Report this spot' })).toBeInTheDocument();
    expect(mySpots.calls()).toBeGreaterThanOrEqual(1);
    expect(verifyCalls).toBe(0);
    expect(claimCalls).toBe(0);
  });

  it('keeps the verify form on a spot someone else shared (#810)', async () => {
    useSpotHandlers();
    const mySpots = useMySpots([
      ownSpot({ ...spot, id: '0b8f6c3a-0000-0000-0000-0000000000ff' }),
    ]);

    renderSpotDetail();

    await waitFor(() => expect(mySpots.calls()).toBeGreaterThanOrEqual(1));
    expect(await screen.findByLabelText(/Verify — what did you observe/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit verification' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'I parked here' })).toBeInTheDocument();
    expect(screen.queryByText('You shared this spot')).not.toBeInTheDocument();
  });

  it('requires confirmation before an irreversible claim, then shows success', async () => {
    useSpotHandlers();
    let activeFetches = 0;
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () =>
        HttpResponse.json({ ...spot, status: 'FILLED' }),
      ),
      http.get(`${API_BASE}/parking/sessions/active`, () => {
        activeFetches += 1;
        return HttpResponse.json({
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          status: 'ACTIVE',
          parkingSource: 'COMMUNITY',
          startedAt: '2026-06-11T09:30:00Z',
          endedAt: null,
          latitude: spot.latitude,
          longitude: spot.longitude,
          estimatedFee: null,
          lastConfirmedAt: '2026-07-25T10:00:00.000Z',
          completionType: null,
        });
      }),
    );

    const { queryClient } = renderSpotDetail();
    const user = userEvent.setup();

    // First tap only reveals the confirmation — no request fires yet.
    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    expect(await screen.findByRole('button', { name: 'Yes, I parked here' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));
    expect(
      await screen.findByText('Parked — your session is active and the spot is marked filled.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(activeFetches).toBeGreaterThanOrEqual(1));

    // A filled spot is hidden from everyone but its owner: the claimer's next read answers 404.
    server.use(http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, spotGone));
    await queryClient.invalidateQueries({ queryKey: parkingKeys.spot(SPOT_ID) });
    await waitFor(() =>
      expect(queryClient.getQueryState(parkingKeys.spot(SPOT_ID))?.status).toBe('error'),
    );
    expect(screen.getByRole('heading', { name: 'Test Street 1' })).toBeInTheDocument();
    expect(screen.queryByTestId('spot-gone')).not.toBeInTheDocument();
  });

  it('repeats a claim whose answer was lost under the same idempotency key', async () => {
    useSpotHandlers();
    const keys: Array<string | null> = [];
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, ({ request }) => {
        keys.push(request.headers.get('Idempotency-Key'));
        return keys.length === 1
          ? HttpResponse.error()
          : HttpResponse.json({ ...spot, status: 'FILLED' });
      }),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );

    renderSpotDetail();
    const user = userEvent.setup();
    for (const attempt of [1, 2]) {
      await user.click(await screen.findByRole('button', { name: 'I parked here' }));
      await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));
      await waitFor(() => expect(keys).toHaveLength(attempt));
    }

    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('lets the user cancel an unintended claim without firing a request', async () => {
    useSpotHandlers();
    let claimCalls = 0;
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () => {
        claimCalls += 1;
        return HttpResponse.json({ ...spot, status: 'FILLED' });
      }),
    );

    renderSpotDetail();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    // Back to the initial affordance, and the claim endpoint was never called.
    expect(screen.getByRole('button', { name: 'I parked here' })).toBeInTheDocument();
    expect(claimCalls).toBe(0);
  });

  it('preserves an existing ACTIVE session when claim returns ACTIVE_PARKING_SESSION_EXISTS', async () => {
    useSpotHandlers();
    let activeFetches = 0;
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () =>
        HttpResponse.json(apiErrorBody('ACTIVE_PARKING_SESSION_EXISTS', 'Active session exists'), {
          status: 409,
        }),
      ),
      http.get(`${API_BASE}/parking/sessions/active`, () => {
        activeFetches += 1;
        return HttpResponse.json({
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          status: 'ACTIVE',
          parkingSource: 'MANUAL',
          startedAt: '2026-06-11T08:00:00Z',
          endedAt: null,
          latitude: 40.0,
          longitude: 29.0,
          estimatedFee: null,
          lastConfirmedAt: '2026-07-25T10:00:00.000Z',
          completionType: null,
        });
      }),
    );

    renderSpotDetail();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));

    expect(
      await screen.findByText(
        'You already have an active parking session. Leave or cancel it before parking here.',
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(activeFetches).toBeGreaterThanOrEqual(1));
    // Spot must not flip to claimed UI when personal claim was rejected.
    expect(screen.queryByText(/your session is active and the spot is marked filled/i)).not.toBeInTheDocument();
  });

  it('keeps the spot, says it is gone and stops offering actions once a claim was refused', async () => {
    useSpotReads(() => spot, spotGone);
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () =>
        HttpResponse.json(apiErrorBody('SPOT_NOT_CLAIMABLE', 'Not claimable'), { status: 409 }),
      ),
    );

    renderSpotDetail();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));

    expect(await screen.findByTestId('spot-gone')).toHaveTextContent(
      'This spot was not found — it may have expired or been removed.',
    );
    expect(screen.getByRole('heading', { name: 'Test Street 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'I parked here' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Submit verification' })).toBeDisabled();
  });

  it('keeps the spot and offers a retry when a later read of it fails', async () => {
    useSpotReads(
      () => spot,
      () => HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Down'), { status: 503 }),
      () => HttpResponse.json(spot),
    );
    const { queryClient } = renderSpotDetail();
    await screen.findByRole('heading', { name: 'Test Street 1' });

    await queryClient.invalidateQueries({ queryKey: parkingKeys.spot(SPOT_ID) });

    const notice = await screen.findByTestId('spot-refresh-failed');
    expect(screen.getByRole('heading', { name: 'Test Street 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'I parked here' })).toBeEnabled();
    await userEvent.setup().click(within(notice).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByTestId('spot-refresh-failed')).not.toBeInTheDocument());
  });

  it('asks the server what became of the spot when its countdown runs out', async () => {
    useSpotReads(() => ({ ...spot, expiresAt: new Date(Date.now() + 400).toISOString() }), spotGone);
    renderSpotDetail();
    await screen.findByRole('heading', { name: 'Test Street 1' });

    await new Promise((resolve) => setTimeout(resolve, 450));
    // The page reads its clock again when the tab is shown, as well as every 30 s.
    document.dispatchEvent(new Event('visibilitychange'));

    expect(await screen.findByTestId('spot-gone')).toBeInTheDocument();
  });

  it('keeps spot details visible when the photo is unavailable', async () => {
    useMySpots();
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json(spot)),
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () =>
        HttpResponse.json(apiErrorBody('MEDIA_ACCESS_UNAVAILABLE', 'Media unavailable'), {
          status: 503,
        }),
      ),
    );

    renderSpotDetail();

    expect(await screen.findByText('The photo is temporarily unavailable.')).toBeInTheDocument();
    // The spot details (summary header) must still render alongside the photo error.
    expect(screen.getByRole('heading', { name: 'Test Street 1' })).toBeInTheDocument();
  });

  it('re-requests the signed URL when "Refresh photo URL" is clicked', async () => {
    let mediaCalls = 0;
    useMySpots();
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json(spot)),
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () => {
        mediaCalls += 1;
        return HttpResponse.json({
          spotId: SPOT_ID,
          mediaId: spot.mediaId,
          accessUrl: 'https://signed.example/photo.jpg',
          expiresAt: '2026-06-11T10:05:00Z',
        });
      }),
    );

    renderSpotDetail();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Refresh photo URL' }));

    await waitFor(() => expect(mediaCalls).toBe(2));
  });
});
