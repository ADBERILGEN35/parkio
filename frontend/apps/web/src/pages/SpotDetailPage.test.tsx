import type { PublicSpot, Spot } from '@parkio/types';
import { delay, http, HttpResponse } from 'msw';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { parkingKeys } from '@/data/keys';
import {
  createTestAppRuntime,
  createTestQueryClient,
  renderWithProviders,
  signInAs,
} from '@/test/utils';
import { SpotDetailPage } from './SpotDetailPage';
import { failNextRead, pressRetry } from '@/test/failedRead';

const spotMap = vi.hoisted(() => ({ fails: false }));

// Leaflet needs real DOM sizing/canvas that jsdom lacks; the map is not under test here.
// `spotMap.fails` makes the map fail (a failed file load ends in the same boundary: lazyMaps.test).
vi.mock('@/components/map/SpotMap', () => ({
  SpotMap: () => {
    if (spotMap.fails) throw new Error('WebGL context lost');
    return <div data-testid="spot-map" />;
  },
}));

const SPOT_ID = '0b8f6c3a-0000-0000-0000-000000000001';

/** A live spot must expire in the future, or the page rightly treats it as over. */
const inTwoHours = () => new Date(Date.now() + 2 * 3_600_000).toISOString();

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
  expiresAt: inTwoHours(),
  createdAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
};

/**
 * The viewer's own spots (`/parking/my-spots` and the single read `/parking/my-spots/{id}`):
 * by default, none — the spot is someone else's. `listed: false` leaves them out of the capped
 * list, as for an owner with more spots than the list returns.
 */
function useMySpots(mySpots: Spot[] = [], { listed = true }: { listed?: boolean } = {}) {
  let calls = 0;
  server.use(
    http.get(`${API_BASE}/parking/my-spots`, () => HttpResponse.json(listed ? mySpots : [])),
    http.get(`${API_BASE}/parking/my-spots/:spotId`, ({ params }) => {
      calls += 1;
      const own = mySpots.find((candidate) => candidate.id === params.spotId);
      return own
        ? HttpResponse.json(own)
        : HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Spot not found'), { status: 404 });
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

function renderSpotDetail() {
  return renderWithProviders(
    <Routes>
      <Route path="/spots/:spotId" element={<SpotDetailPage />} />
    </Routes>,
    { authRoles: ['USER'], initialEntries: [`/spots/${SPOT_ID}`] },
  );
}

describe('SpotDetailPage', () => {
  afterEach(() => {
    spotMap.fails = false;
    vi.useRealTimers();
  });

  it('keeps the spot and its actions when the map fails, and retries in the box (D955-02)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    spotMap.fails = true;
    useSpotHandlers();
    renderSpotDetail();

    expect(await screen.findByRole('heading', { level: 1, name: 'Test Street 1' })).toBeInTheDocument();
    expect(await screen.findByText('The map could not load. The rest of the page still works.')).toBeInTheDocument();
    expect(screen.queryByText(/Something went wrong/i)).not.toBeInTheDocument();

    spotMap.fails = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('spot-map')).toBeInTheDocument();
  });

  it('titles the page with the spot and links back to the map search it came from', async () => {
    useSpotHandlers();
    renderWithProviders(
      <Routes>
        <Route path="/spots/:spotId" element={<SpotDetailPage />} />
      </Routes>,
      {
        authRoles: ['USER'],
        initialEntries: [
          { pathname: `/spots/${SPOT_ID}`, state: { mapSearch: '?lat=41.01&lng=29.02&sort=distance' } },
        ],
      },
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Test Street 1' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to map/i })).toHaveAttribute(
      'href',
      '/map?lat=41.01&lng=29.02&sort=distance',
    );
  });

  it('shows the distance the result card handed over, and none when opened directly (VWB-01)', async () => {
    useSpotHandlers();
    const view = renderWithProviders(
      <Routes>
        <Route path="/spots/:spotId" element={<SpotDetailPage />} />
      </Routes>,
      {
        authRoles: ['USER'],
        initialEntries: [{ pathname: `/spots/${SPOT_ID}`, state: { mapSearch: '?lat=41.01', distanceMeters: 191 } }],
      },
    );
    expect(await screen.findByTestId('spot-distance')).toHaveTextContent('Distance 191 m');
    view.unmount();

    renderSpotDetail();
    expect(await screen.findByRole('heading', { level: 1, name: 'Test Street 1' })).toBeInTheDocument();
    expect(screen.queryByTestId('spot-distance')).not.toBeInTheDocument();
  });

  it('links back to the plain map when opened from a copied link', async () => {
    useSpotHandlers();
    renderSpotDetail();

    expect(await screen.findByRole('heading', { level: 1, name: 'Test Street 1' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to map/i })).toHaveAttribute('href', '/map');
  });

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
    // Reporting one's own spot makes no sense, so the owner is not offered it.
    expect(screen.queryByRole('button', { name: 'Report this spot' })).not.toBeInTheDocument();
    expect(mySpots.calls()).toBeGreaterThanOrEqual(1);
    expect(verifyCalls).toBe(0);
    expect(claimCalls).toBe(0);
  });

  it('recognises the owner even when the spot is beyond the capped my-spots list', async () => {
    useSpotHandlers();
    const mySpots = useMySpots([ownSpot(spot)], { listed: false });

    renderSpotDetail();

    expect(await screen.findByText('You shared this spot')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit verification' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Report this spot' })).not.toBeInTheDocument();
    expect(mySpots.calls()).toBeGreaterThanOrEqual(1);
  });

  it('shows neither the forms nor the owner view while it asks whose spot it is', async () => {
    useSpotHandlers();
    server.use(
      http.get(`${API_BASE}/parking/my-spots/:spotId`, async () => {
        await delay('infinite');
        return HttpResponse.json(null);
      }),
    );

    renderSpotDetail();

    await screen.findByRole('heading', { level: 1 });
    // Give a wrongly decided "not mine" the time to render its forms.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole('status', { name: 'Loading…' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Verify — what did you observe/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Report this spot' })).not.toBeInTheDocument();
    expect(screen.queryByText('You shared this spot')).not.toBeInTheDocument();
  });

  it('asks whose spot it is together with the spot, not after it', async () => {
    const mySpots = useMySpots();
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, async () => {
        await delay('infinite');
        return HttpResponse.json(spot);
      }),
    );

    renderSpotDetail();

    await waitFor(() => expect(mySpots.calls()).toBe(1));
  });

  it('offers the forms when the ownership read fails', async () => {
    useSpotHandlers();
    server.use(
      http.get(`${API_BASE}/parking/my-spots/:spotId`, () =>
        HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Unavailable'), { status: 503 }),
      ),
    );

    renderSpotDetail();

    expect(await screen.findByLabelText(/Verify — what did you observe/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Report this spot' })).toBeInTheDocument();
    expect(screen.queryByText('You shared this spot')).not.toBeInTheDocument();
  });

  it('knows an own spot at once from the cached my-spots list', async () => {
    useSpotHandlers();
    // The single read never answers: the cached list alone must decide.
    server.use(
      http.get(`${API_BASE}/parking/my-spots/:spotId`, async () => {
        await delay('infinite');
        return HttpResponse.json(null);
      }),
    );
    const queryClient = createTestQueryClient();
    const runtime = createTestAppRuntime(queryClient, [`/spots/${SPOT_ID}`]);
    signInAs(runtime, ['USER']);
    queryClient.setQueryData(parkingKeys.mySpots(), [ownSpot(spot)]);

    renderWithProviders(
      <Routes>
        <Route path="/spots/:spotId" element={<SpotDetailPage />} />
      </Routes>,
      { runtime, initialEntries: [`/spots/${SPOT_ID}`] },
    );

    expect(await screen.findByText('You shared this spot')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading…' })).not.toBeInTheDocument();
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

    renderSpotDetail();
    const user = userEvent.setup();

    // First tap only reveals the confirmation — no request fires yet.
    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    expect(await screen.findByRole('button', { name: 'Yes, I parked here' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));
    expect(
      await screen.findByText('Parked — your session is active and the spot is marked filled.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(activeFetches).toBeGreaterThanOrEqual(1));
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

  it('counts down while open and closes the actions when the server says the spot is gone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useMySpots();
    const almostOver = { ...spot, expiresAt: new Date(Date.now() + 90_000).toISOString() };
    let reads = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => {
        reads += 1;
        return reads <= 2
          ? HttpResponse.json(almostOver)
          : HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Spot not found'), { status: 404 });
      }),
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () =>
        HttpResponse.json(apiErrorBody('MEDIA_ACCESS_UNAVAILABLE', 'Media unavailable'), { status: 503 }),
      ),
    );

    renderSpotDetail();

    expect(await screen.findAllByText(/1m left/)).not.toHaveLength(0);
    await act(async () => {
      vi.advanceTimersByTime(31_000);
    });
    expect(await screen.findAllByText(/Less than a minute left/)).not.toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Submit verification' })).toBeEnabled();

    // The next poll: the spot expired on the server.
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(await screen.findByRole('heading', { name: 'Spot not found' })).toBeInTheDocument();
    expect(reads).toBe(3);

    // A spot that is gone is not polled again.
    await act(async () => {
      vi.advanceTimersByTime(65_000);
    });
    expect(reads).toBe(3);
  });

  it('keeps the actions open when a fast device clock is past the server expiry', async () => {
    useMySpots();
    // The phone clock runs three minutes ahead: by its clock the spot ended a minute ago.
    const live = { ...spot, expiresAt: new Date(Date.now() - 60_000).toISOString() };
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json(live)),
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () =>
        HttpResponse.json(apiErrorBody('MEDIA_ACCESS_UNAVAILABLE', 'Media unavailable'), { status: 503 }),
      ),
    );

    renderSpotDetail();

    expect(await screen.findAllByText(/Less than a minute left/)).not.toHaveLength(0);
    expect(screen.queryByText(/Expired/)).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Submit verification' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'I parked here' })).toBeEnabled();
  });

  it('does not show a filled spot as counting down', async () => {
    useMySpots();
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () =>
        HttpResponse.json({ ...spot, status: 'FILLED' }),
      ),
    );

    renderSpotDetail();

    expect(await screen.findAllByText(/^Ended/)).not.toHaveLength(0);
    expect(screen.queryByText(/hours? left/)).not.toBeInTheDocument();
  });

  it('reloads the spot after a refused claim so the page shows that it was taken', async () => {
    useMySpots();
    let spotReads = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => {
        spotReads += 1;
        return HttpResponse.json(spotReads === 1 ? spot : { ...spot, status: 'FILLED' });
      }),
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () =>
        HttpResponse.json(apiErrorBody('SPOT_NOT_CLAIMABLE', 'Not claimable'), { status: 409 }),
      ),
    );

    renderSpotDetail();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));

    expect(await screen.findByText(/This spot can no longer be verified or claimed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'I parked here' })).toBeDisabled();
  });

  it('sends one claim for a double click on the confirmation', async () => {
    useSpotHandlers();
    let claimCalls = 0;
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () => {
        claimCalls += 1;
        return HttpResponse.json({ ...spot, status: 'FILLED' });
      }),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );

    renderSpotDetail();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    const confirm = screen.getByRole('button', { name: 'Yes, I parked here' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(
      await screen.findByText('Parked — your session is active and the spot is marked filled.'),
    ).toBeInTheDocument();
    expect(claimCalls).toBe(1);
  });

  it('tells a visitor that a spot which disappeared is gone, without repeating the title', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () =>
        HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Spot not found'), { status: 404 }),
      ),
    );

    renderSpotDetail();

    expect(await screen.findByRole('heading', { name: 'Spot not found' })).toBeInTheDocument();
    expect(
      screen.getByText('This spot was not found — it may have expired or been removed.'),
    ).toBeInTheDocument();
  });

  it('never shows the owner which moderator account rejected the spot', async () => {
    const moderatorId = '0b8f6c3a-0000-0000-0000-0000000000bb';
    const rejected = {
      ...spot,
      status: 'REJECTED',
      rejection: {
        code: 'MANUAL_MODERATOR_REJECTION',
        source: 'MODERATOR',
        message: null,
        moderatorNote: null,
        rejectedAt: '2026-06-11T09:30:00Z',
        policyVersion: null,
        rejectedBy: moderatorId,
      },
    } as unknown as PublicSpot;
    useMySpots([ownSpot(rejected)]);
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json(rejected)),
    );

    renderSpotDetail();

    expect(await screen.findByTestId('moderation-decision-card')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(moderatorId);
  });

  it('asks once for a fresh photo link when the image fails, then shows the placeholder', async () => {
    useMySpots();
    let linkCalls = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json(spot)),
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () => {
        linkCalls += 1;
        return HttpResponse.json({
          spotId: SPOT_ID,
          mediaId: spot.mediaId,
          accessUrl: `https://signed.example/photo.jpg?sig=${linkCalls}`,
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        });
      }),
    );

    renderSpotDetail();

    // An expired link: the page fetches a new one by itself and shows the photo again.
    fireEvent.error(await screen.findByRole('img', { name: 'Parking spot' }));
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Parking spot' })).toHaveAttribute(
        'src',
        'https://signed.example/photo.jpg?sig=2',
      ),
    );

    // It fails again: no loop, the placeholder with its retry button.
    fireEvent.error(screen.getByRole('img', { name: 'Parking spot' }));
    expect(await screen.findByText('The photo is temporarily unavailable.')).toBeInTheDocument();
    expect(linkCalls).toBe(2);
  });

  it('asks for a reason in the app language and reloads a spot that is gone when reported', async () => {
    useMySpots();
    let spotReads = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => {
        spotReads += 1;
        return HttpResponse.json(spot);
      }),
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () =>
        HttpResponse.json(apiErrorBody('MEDIA_ACCESS_UNAVAILABLE', 'Media unavailable'), { status: 503 }),
      ),
      http.post(`${API_BASE}/moderation/reports`, () =>
        HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Spot not found'), { status: 404 }),
      ),
    );

    renderSpotDetail();
    const user = userEvent.setup();
    const submit = await screen.findByRole('button', { name: 'Report this spot' });

    await user.click(submit);
    expect(await screen.findByText('Select a reason…', { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByText('Select a reason')).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('What is wrong with this spot?'), 'WRONG_LOCATION');
    const readsBefore = spotReads;
    await user.click(submit);
    await waitFor(() => expect(spotReads).toBeGreaterThan(readsBefore));
  });

  it('limits a report description to what the server stores and shows the count', async () => {
    useSpotHandlers();

    renderSpotDetail();

    const details = await screen.findByLabelText('Details (optional)');
    expect(details).toHaveAttribute('maxLength', '1000');
    fireEvent.change(details, { target: { value: 'a'.repeat(12) } });
    expect(screen.getByText('12 / 1000 characters')).toBeInTheDocument();
  });

  it('re-requests the signed URL when "Refresh photo link" is clicked', async () => {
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

    await user.click(await screen.findByRole('button', { name: 'Refresh photo link' }));

    await waitFor(() => expect(mediaCalls).toBe(2));
  });
});

describe('SpotDetailPage after a failed read (E2E-WE-41)', () => {
  it('offers a retry that refetches the spot', async () => {
    useSpotHandlers();
    failNextRead(`/parking/spots/${SPOT_ID}`);
    renderSpotDetail();

    await pressRetry();
    expect(await screen.findByRole('heading', { level: 1, name: 'Test Street 1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
