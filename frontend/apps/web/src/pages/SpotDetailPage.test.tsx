import type { PublicSpot, Spot, SpotRejection } from '@parkio/types';
import { delay, http, HttpResponse } from 'msw';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { parkingKeys } from '@/data/keys';
import i18n from '@/i18n';
import { formatInstant } from '@/lib/format';
import {
  createTestAppRuntime,
  createTestQueryClient,
  renderWithProviders,
  signInAs,
} from '@/test/utils';
import { SpotDetailPage } from './SpotDetailPage';
import { failNextRead, pressRetry } from '@/test/failedRead';

const spotMap = vi.hoisted(() => ({ fails: false, ariaLabel: undefined as string | undefined }));

// Leaflet needs real DOM sizing/canvas that jsdom lacks; the map is not under test here.
// `spotMap.fails` makes the map fail (a failed file load ends in the same boundary: lazyMaps.test).
vi.mock('@/components/map/SpotMap', () => ({
  SpotMap: ({ ariaLabel }: { ariaLabel?: string }) => {
    spotMap.ariaLabel = ariaLabel;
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

function renderSpotDetail(queryClient = createTestQueryClient()) {
  const initialEntries = [`/spots/${SPOT_ID}`];
  const runtime = createTestAppRuntime(queryClient, initialEntries);
  signInAs(runtime, ['USER']);
  return renderWithProviders(
    <Routes>
      <Route path="/spots/:spotId" element={<SpotDetailPage />} />
    </Routes>,
    { runtime, initialEntries },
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
    // An expected refusal is a plain sentence: no code, no trace id.
    expect(screen.queryByText(/ALREADY_VERIFIED/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Trace/i)).not.toBeInTheDocument();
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

  it.each([
    ['someone else’s', false],
    ['the viewer’s own', true],
  ])('takes the answer’s word that the spot is %s, without asking again', async (_, viewerOwnsSpot) => {
    useSpotHandlers();
    // The list would say the opposite: only the spot's own answer may decide.
    const mySpots = useMySpots(viewerOwnsSpot ? [] : [ownSpot(spot)]);
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json({ ...spot, viewerOwnsSpot })),
    );

    renderSpotDetail();

    if (viewerOwnsSpot) {
      expect(await screen.findByText('You shared this spot')).toBeInTheDocument();
    } else {
      expect(await screen.findByRole('button', { name: 'Submit verification' })).toBeInTheDocument();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mySpots.calls()).toBe(0);
  });

  it('asks whose spot it is when the answer does not say (null, as an older server without the field)', async () => {
    useSpotHandlers();
    const mySpots = useMySpots([ownSpot(spot)]);
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json({ ...spot, viewerOwnsSpot: null })),
    );

    renderSpotDetail();

    expect(await screen.findByText('You shared this spot')).toBeInTheDocument();
    expect(mySpots.calls()).toBe(1);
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

  it('keeps the keyboard with the claim question, before, after and when it fails (WM-19)', async () => {
    useSpotHandlers();
    let claims = 0;
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, async () => {
        claims += 1;
        if (claims > 1) return HttpResponse.json({ ...spot, status: 'FILLED' });
        await held;
        return HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Internal error'), { status: 500 });
      }),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );
    renderSpotDetail();
    const user = userEvent.setup();
    const claim = () => screen.getByRole('button', { name: 'I parked here' });
    await screen.findByRole('button', { name: 'I parked here' });

    const ask = async () => {
      claim().focus();
      await user.keyboard('{Enter}');
      const question = screen.getByRole('dialog', {
        name: 'This saves your parked location and marks the spot filled for everyone. Continue?',
      });
      // On the answer that changes nothing: the press that opened it must not answer it.
      await waitFor(() => expect(within(question).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    };

    await ask();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(claim()).toHaveFocus());

    await ask();
    await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));
    // Too late to take it back: the question stays until the answer is there.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    answer();
    await waitFor(() => expect(claim()).toHaveFocus());

    await ask();
    await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Actions' })).toHaveFocus());
  });

  it.each([
    ['fails', 500],
    ['succeeds', 200],
  ])('does not take the focus from a report that is being typed when the claim %s', async (_, status) => {
    useSpotHandlers();
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, async () => {
        await held;
        return HttpResponse.json(
          status === 200 ? { ...spot, status: 'FILLED' } : apiErrorBody('INTERNAL_ERROR', 'Internal error'),
          { status },
        );
      }),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );
    renderSpotDetail();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));
    const details = screen.getByRole('textbox', { name: 'Details (optional)' });
    await user.type(details, 'the sign');

    answer();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.keyboard(' says no');
    expect(details).toHaveValue('the sign says no');
  });

  // With the record's id the card changes before the claim reports its success; an older server sends none.
  it.each([
    ['with', { parkingSessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
    ['without', {}],
  ])('ends on the heading after a claim %s a record id, also where a press does not focus', async (_, record) => {
    useSpotHandlers();
    const none = {};
    let claimed: object = none;
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json({ ...spot, ...claimed })),
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () => {
        claimed = { status: 'FILLED', ...record };
        return HttpResponse.json({ ...spot, ...claimed });
      }),
      // The claim reports its success only after this read.
      http.get(`${API_BASE}/parking/sessions/active`, async () => {
        await delay(claimed === none ? 0 : 100);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderSpotDetail();
    const claim = await screen.findByRole('button', { name: 'I parked here' });
    // Safari: the focus stays where it was before the press.
    screen.getByRole('textbox', { name: 'Details (optional)' }).focus();
    fireEvent.click(claim);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus());

    fireEvent.click(screen.getByRole('button', { name: 'Yes, I parked here' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Actions' })).toHaveFocus();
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
    expect(screen.queryByTestId('refresh-failed')).not.toBeInTheDocument();
    expect(reads).toBe(3);

    // A spot that is gone is not polled again.
    await act(async () => {
      vi.advanceTimersByTime(65_000);
    });
    expect(reads).toBe(3);
  });

  it('says that the page is out of date while its refresh fails, and offers another try (WM-6)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useSpotHandlers();
    let failing = false;
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () =>
        failing
          ? HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Internal error'), { status: 500 })
          : HttpResponse.json(spot),
      ),
    );
    renderSpotDetail();
    expect(await screen.findByRole('heading', { level: 1, name: 'Test Street 1' })).toBeInTheDocument();
    expect(screen.queryByTestId('refresh-failed')).not.toBeInTheDocument();

    failing = true;
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(await screen.findByText("Couldn't refresh this page. It may be out of date.")).toBeInTheDocument();
    const notice = screen.getByTestId('refresh-failed');
    expect(screen.getByRole('heading', { level: 1, name: 'Test Street 1' })).toBeInTheDocument();

    failing = false;
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByTestId('refresh-failed')).not.toBeInTheDocument());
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
    expect(screen.getByRole('heading', { name: 'Actions' })).toHaveFocus();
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

  describe('with a photo host that fails (WM-4)', () => {
    const photo = () => screen.getByRole('img', { name: 'Parking spot' });
    const link = {
      spotId: SPOT_ID,
      mediaId: spot.mediaId,
      // Links are signed for a window: every answer within it carries the same address.
      accessUrl: 'https://signed.example/photo.jpg?sig=1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    };

    it('loads the photo again under the same address, by itself once and then with every press', async () => {
      useSpotHandlers();
      server.use(http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () => HttpResponse.json(link)));
      renderSpotDetail();
      const user = userEvent.setup();

      const first = await screen.findByRole('img', { name: 'Parking spot' });
      fireEvent.error(first);
      await waitFor(() => expect(photo()).not.toBe(first));

      for (let press = 0; press < 2; press += 1) {
        const failed = photo();
        fireEvent.error(failed);
        await user.click(await screen.findByRole('button', { name: 'Retry' }));
        await waitFor(() => expect(photo()).not.toBe(failed));
        expect(photo()).toHaveAttribute('src', link.accessUrl);
      }
    });

    it('keeps a photo on screen when only its link could not be renewed', async () => {
      useSpotHandlers();
      let linkCalls = 0;
      server.use(
        http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () => {
          linkCalls += 1;
          return linkCalls === 1
            ? HttpResponse.json(link)
            : HttpResponse.json(apiErrorBody('MEDIA_ACCESS_UNAVAILABLE', 'Media unavailable'), { status: 503 });
        }),
      );
      const { queryClient } = renderSpotDetail();
      const shown = await screen.findByRole('img', { name: 'Parking spot' });

      await act(() => queryClient.refetchQueries({ queryKey: parkingKeys.spotMediaAccessUrl(SPOT_ID) }));

      await waitFor(() => expect(linkCalls).toBe(2));
      expect(photo()).toBe(shown);
      expect(screen.queryByText('The photo is temporarily unavailable.')).not.toBeInTheDocument();
    });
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

  it('asks for the observation in Turkish and ties the message to the field', async () => {
    await i18n.changeLanguage('tr');
    try {
      useSpotHandlers();
      renderSpotDetail();
      const user = userEvent.setup();

      await user.click(await screen.findByRole('button', { name: 'Doğrulamayı gönder' }));

      const field = await screen.findByLabelText('Doğrula — ne gördünüz?');
      await waitFor(() => expect(field).toHaveAccessibleDescription(/Ne gördüğünüzü seçin\./));
      expect(field).toBeInvalid();
      expect(document.body).not.toHaveTextContent(/Select a result/i);

      await user.click(screen.getByRole('button', { name: 'Bu yeri bildir' }));
      const reason = screen.getByRole('combobox', { name: 'Bu park yerinde ne yanlış?' });
      await waitFor(() => expect(reason).toHaveAccessibleDescription('Bir neden seçin…'));
      expect(reason).toBeInvalid();
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('names the map after the spot', async () => {
    useSpotHandlers();
    renderSpotDetail();

    expect(await screen.findByTestId('spot-map')).toBeInTheDocument();
    expect(spotMap.ariaLabel).toBe('Map of Test Street 1');
  });

  it('limits a report description to what the server stores and shows the count', async () => {
    useSpotHandlers();

    renderSpotDetail();

    const details = await screen.findByLabelText('Details (optional)');
    expect(details).toHaveAttribute('maxLength', '1000');
    fireEvent.change(details, { target: { value: 'a'.repeat(12) } });
    expect(screen.getByText('12 / 1000 characters')).toBeInTheDocument();
  });

  it('describes the spot, not how the page works (PG-8)', async () => {
    useSpotHandlers();
    renderSpotDetail();

    expect(await screen.findByRole('img', { name: 'Parking spot' })).toBeInTheDocument();
    expect(await screen.findByTestId('spot-map')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /photo link/i })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(
      /photo link|41\.01|verification history|record was last updated|on the main map/i,
    );
  });

  // It is the judgement of the driver who shared it, whichever it is.
  it.each(['LEGAL', 'UNCERTAIN'] as const)('says that a legal status of %s is no guarantee', async (legalStatus) => {
    useSpotHandlers();
    serveSpotWith({ legalStatus });
    renderSpotDetail();

    expect(await screen.findByText('Community-reported — not a guarantee.')).toBeInTheDocument();
  });

  it('opens the position of a live spot of another driver in a map (PG-1)', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    useSpotHandlers();
    serveSpotWith({ viewerOwnsSpot: false });
    renderSpotDetail();

    await userEvent.setup().click(await screen.findByRole('button', { name: /^Directions/ }));

    expect(open).toHaveBeenCalledExactlyOnceWith(
      'https://www.openstreetmap.org/?mlat=41.01&mlon=29.02#map=18/41.01/29.02',
      '_blank',
      'noopener,noreferrer',
    );
    open.mockRestore();
  });

  it('says so when the browser opens no map for the way (PG-1)', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => {
      throw new Error('blocked');
    });
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    useSpotHandlers();
    serveSpotWith({ viewerOwnsSpot: false });
    renderSpotDetail();

    await userEvent.setup().click(await screen.findByRole('button', { name: /^Directions/ }));

    expect(showError).toHaveBeenCalledExactlyOnceWith("Couldn't open maps. Try again.");
    open.mockRestore();
    showError.mockRestore();
  });

  it.each([
    ['the own spot', { viewerOwnsSpot: true }],
    ['a spot that ended', { viewerOwnsSpot: false, status: 'EXPIRED' as const }],
  ])('offers no way to %s (PG-1)', async (_, change) => {
    useSpotHandlers();
    serveSpotWith(change);
    const { queryClient } = renderSpotDetail();

    expect(await screen.findByRole('heading', { level: 1, name: 'Test Street 1' })).toBeInTheDocument();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByRole('button', { name: /directions/i })).not.toBeInTheDocument();
  });

  it.each([
    ['PENDING_VALIDATION', /^Your photo is being checked, usually in under a minute\./],
    ['PENDING_REVIEW', /^Waiting for a moderator;/],
  ] as const)('tells the owner of a %s spot what happens now (PG-9)', async (status, note) => {
    useSpotHandlers();
    serveSpotWith({ status, viewerOwnsSpot: true, expiresAt: null });
    renderSpotDetail();

    expect(await screen.findByText('You shared this spot')).toBeInTheDocument();
    expect(screen.getByText(note)).toBeInTheDocument();
    expect(screen.queryByText(/You cannot verify or claim/)).not.toBeInTheDocument();
  });
});

/** Serves the spot page's spot with these fields changed. */
function serveSpotWith(change: Partial<PublicSpot>) {
  server.use(http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json({ ...spot, ...change })));
}

function refusal(code: string, source: string): SpotRejection {
  return {
    code,
    source,
    message: 'Sunucunun cümlesi.',
    moderatorNote: null,
    rejectedAt: '2026-06-11T09:30:00Z',
    rejectedBy: null,
    policyVersion: null,
  };
}

describe('SpotDetailPage after a refusal (D-B6, PG-3, PG-11)', () => {
  function serveDecision() {
    const reads = { decisions: 0 };
    server.use(
      http.get(`${API_BASE}/moderation/cases/me`, () => {
        reads.decisions += 1;
        return HttpResponse.json([
          {
            id: '0b8f6c3a-0000-0000-0000-0000000000c1',
            reason: 'WRONG_LOCATION',
            resolutionAction: 'REJECT',
            resolvedAt: '2026-06-13T13:00:00Z',
            appealable: true,
            appealStatus: null,
            targetType: 'PARKING_SPOT',
            spotId: SPOT_ID,
            appealDeadline: '2026-07-13T13:00:00Z',
          },
        ]);
      }),
    );
    return reads;
  }

  it('tells the owner why', async () => {
    useSpotHandlers();
    serveSpotWith({ status: 'EXPIRED', viewerOwnsSpot: true });
    serveDecision();
    renderSpotDetail();

    expect(
      await screen.findByText('A moderator rejected this spot after its listing ended. Reason: Wrong location.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Appeal this decision' })).toHaveAttribute(
      'href',
      '/reports?caseId=0b8f6c3a-0000-0000-0000-0000000000c1',
    );
  });

  it('tells the owner why a moderator took the spot down while it was live, and where to appeal (PG-11)', async () => {
    useSpotHandlers();
    serveSpotWith({
      status: 'REJECTED',
      viewerOwnsSpot: true,
      rejection: refusal('MANUAL_MODERATOR_REJECTION', 'MODERATOR'),
    });
    serveDecision();
    renderSpotDetail();

    expect(await screen.findByText('Reason: Wrong location.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Appeal this decision' })).toHaveAttribute(
      'href',
      '/reports?caseId=0b8f6c3a-0000-0000-0000-0000000000c1',
    );
    expect(screen.queryByText(/after its listing ended/)).not.toBeInTheDocument();
  });

  it.each([true, false])(
    'offers a new photo after an automatic refusal to the owner only (owner: %s, PG-3)',
    async (viewerOwnsSpot) => {
      useSpotHandlers();
      serveSpotWith({ status: 'REJECTED', viewerOwnsSpot, rejection: refusal('IMAGE_TOO_DARK', 'AI_POLICY') });
      const reads = serveDecision();
      const { queryClient } = renderSpotDetail();

      expect(await screen.findByText('The photo is too dark to evaluate.')).toBeInTheDocument();
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      const sentence = screen.queryByText('You can share the same place again with a new photo.');
      const link = screen.queryByRole('link', { name: 'Share a spot' });
      if (viewerOwnsSpot) {
        expect(sentence).toBeInTheDocument();
        expect(link).toHaveAttribute('href', '/upload');
      } else {
        expect(sentence).not.toBeInTheDocument();
        expect(link).not.toBeInTheDocument();
      }
      expect(reads.decisions).toBe(0);
    },
  );

  it('neither asks nor tells anybody else', async () => {
    useSpotHandlers();
    serveSpotWith({ status: 'EXPIRED', viewerOwnsSpot: false });
    const reads = serveDecision();
    const { queryClient } = renderSpotDetail();

    expect(await screen.findByText(/can no longer be verified or claimed/)).toBeInTheDocument();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByText(/moderator rejected/)).not.toBeInTheDocument();
    expect(reads.decisions).toBe(0);
  });
});

describe('SpotDetailPage with a community warning (D-B1)', () => {
  it('says what a report does before the first one', async () => {
    useSpotHandlers();
    renderSpotDetail();

    const field = await screen.findByLabelText('Verify — what did you observe?');
    expect(field).toHaveAccessibleDescription(
      'If one driver reports "Filled" or "Illegal or risky", the spot is shown with a warning; if two drivers report "Filled" or any problem, it leaves the map.',
    );
    expect(screen.queryByText(/A driver reported/)).not.toBeInTheDocument();
  });

  it('shows the warning, keeps the actions and the countdown, and says what the next report does', async () => {
    useSpotHandlers();
    serveSpotWith({ status: 'SUSPICIOUS', communityWarning: 'MAYBE_TAKEN' });
    renderSpotDetail();

    expect(await screen.findByText('A driver reported that this spot may be taken.')).toBeInTheDocument();
    expect(await screen.findByLabelText('Verify — what did you observe?')).toHaveAccessibleDescription(
      'A driver has already reported this spot. If you report "Filled" or a problem, it leaves the map; "Available" confirms it again.',
    );
    expect(screen.getByRole('button', { name: 'I parked here' })).toBeEnabled();
    expect(screen.getAllByText(/left/).length).toBeGreaterThan(0);
  });

  it('shows no countdown on a suspicious spot that left the map', async () => {
    useMySpots([ownSpot({ ...spot, status: 'SUSPICIOUS' })]);
    serveSpotWith({ status: 'SUSPICIOUS', viewerOwnsSpot: true, communityWarning: null });
    renderSpotDetail();

    expect(await screen.findAllByText(/^Not shown on the map/)).not.toHaveLength(0);
    expect(screen.queryByText(/hours? left|h left|m left/)).not.toBeInTheDocument();
  });
});

const PARKED_SESSION_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const claimedByMe = { status: 'FILLED', viewerOwnsSpot: false, parkingSessionId: PARKED_SESSION_ID } as const;

function serveActiveSession(session: Record<string, unknown> | null, delayMs = 0) {
  let calls = 0;
  server.use(
    http.get(`${API_BASE}/parking/sessions/active`, async () => {
      calls += 1;
      if (delayMs) await delay(delayMs);
      return session === null
        ? new HttpResponse(null, { status: 204 })
        : HttpResponse.json({
            id: PARKED_SESSION_ID,
            status: 'ACTIVE',
            parkingSource: 'COMMUNITY',
            startedAt: new Date(Date.now() - 60_000).toISOString(),
            endedAt: null,
            latitude: spot.latitude,
            longitude: spot.longitude,
            estimatedFee: null,
            lastConfirmedAt: new Date(Date.now() - 60_000).toISOString(),
            completionType: null,
            ...session,
          });
    }),
  );
  return { calls: () => calls };
}

describe('SpotDetailPage for the driver who parked there (D-H2)', () => {
  it('shows the running record with a link to it, no forms to verify or claim, and no countdown', async () => {
    useSpotHandlers();
    serveSpotWith(claimedByMe);
    serveActiveSession({ claimUndoableUntil: new Date(Date.now() + 4 * 60_000).toISOString() });
    renderSpotDetail();

    expect(await screen.findByText('You parked here.')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Open your parking record on the map' })).toHaveAttribute(
      'href',
      '/map',
    );
    expect(screen.getByText(/^Marked it by mistake\? Cancel before .+ and the spot opens again\.$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit verification' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'I parked here' })).not.toBeInTheDocument();
    expect(screen.queryByText(/can no longer be verified or claimed/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Report this spot' })).toBeEnabled();
    expect(screen.getAllByText(/^Ended/)).not.toHaveLength(0);
    // The stored expiry stays in the answer; the page must not print it as an end still to come.
    expect(document.body).not.toHaveTextContent(formatInstant(spot.expiresAt!, 'en'));
  });

  it('links to the history once the record is over', async () => {
    useSpotHandlers();
    serveSpotWith(claimedByMe);
    serveActiveSession(null);
    renderSpotDetail();

    expect(
      await screen.findByText('This parking record of yours has ended; you can see it in your parking history.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Parking history' })).toHaveAttribute(
      'href',
      '/profile?section=parking-history',
    );
  });

  it('offers a retry when the record cannot be read', async () => {
    useSpotHandlers();
    serveSpotWith(claimedByMe);
    serveActiveSession({});
    failNextRead('/parking/sessions/active');
    renderSpotDetail();

    expect(await screen.findByText("Couldn't check your parking record.")).toBeInTheDocument();
    await pressRetry();
    expect(await screen.findByRole('link', { name: 'Open your parking record on the map' })).toBeInTheDocument();
  });

  // A driver who comes from the map: it has read that no record was running.
  async function claimAfterTheMap() {
    serveSpotWith({ viewerOwnsSpot: false });
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () => {
        serveSpotWith(claimedByMe);
        return HttpResponse.json({ ...spot, ...claimedByMe });
      }),
    );
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(parkingKeys.activeSession(), null);
    const saidEnded = vi.fn();
    const watcher = new MutationObserver(() => {
      if (document.body.textContent?.includes('record of yours has ended')) saidEnded();
    });
    watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
    renderSpotDetail(queryClient);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    await user.click(await screen.findByRole('button', { name: 'Yes, I parked here' }));
    return { saidEnded, stop: () => watcher.disconnect() };
  }

  it('never calls a record ended that was only read before the claim', async () => {
    useSpotHandlers();
    serveActiveSession({}, 300);
    const { saidEnded, stop } = await claimAfterTheMap();

    expect(await screen.findByRole('link', { name: 'Open your parking record on the map' })).toBeInTheDocument();
    expect(saidEnded).not.toHaveBeenCalled();
    stop();
  });

  it('offers a retry when the record cannot be read after the claim', async () => {
    useSpotHandlers();
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Internal error'), { status: 500 }),
      ),
    );
    const { saidEnded, stop } = await claimAfterTheMap();

    expect(await screen.findByText("Couldn't check your parking record.")).toBeInTheDocument();
    serveActiveSession({});
    await pressRetry();
    expect(await screen.findByRole('link', { name: 'Open your parking record on the map' })).toBeInTheDocument();
    // The button that held the focus is gone: the keyboard goes on from the page, not from its start.
    expect(document.body).not.toHaveFocus();
    expect(saidEnded).not.toHaveBeenCalled();
    stop();
  });

  it('goes from the claim straight to the record', async () => {
    useSpotHandlers();
    serveSpotWith({ viewerOwnsSpot: false });
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () => {
        serveSpotWith(claimedByMe);
        return HttpResponse.json({ ...spot, ...claimedByMe });
      }),
    );
    serveActiveSession({});
    renderSpotDetail();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));

    expect(await screen.findByText('You parked here.')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Open your parking record on the map' })).toBeInTheDocument();
  });
});

describe('SpotDetailPage after an expected refusal', () => {
  it('links to the running record when it stops the claim', async () => {
    useSpotHandlers();
    serveActiveSession({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' });
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, () =>
        HttpResponse.json(apiErrorBody('ACTIVE_PARKING_SESSION_EXISTS', 'Active session exists'), { status: 409 }),
      ),
    );
    renderSpotDetail();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));

    expect(await screen.findByRole('link', { name: 'Open your parking record on the map' })).toHaveAttribute(
      'href',
      '/map',
    );
    expect(document.body).not.toHaveTextContent('ACTIVE_PARKING_SESSION_EXISTS');
  });

  const claim = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'I parked here' }));
    await user.click(screen.getByRole('button', { name: 'Yes, I parked here' }));
  };
  const refused = (code: string) => () => HttpResponse.json(apiErrorBody(code, 'Refused.'), { status: 409 });
  const verify = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.selectOptions(await screen.findByLabelText(/Verify — what did you observe/), 'AVAILABLE');
    await user.click(screen.getByRole('button', { name: 'Submit verification' }));
  };
  const report = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.selectOptions(await screen.findByLabelText('What is wrong with this spot?'), 'WRONG_LOCATION');
    await user.click(screen.getByRole('button', { name: 'Report this spot' }));
  };

  it.each([
    { action: 'verify', press: verify, answer: refused('ALREADY_VERIFIED'), says: 'You have already verified this spot.' },
    { action: 'verify, without an answer', press: verify, answer: () => HttpResponse.error(), says: 'Could not submit verification.' },
    { action: 'claim', press: claim, answer: refused('ACTIVE_PARKING_SESSION_EXISTS'), says: 'You already have an active parking session.' },
    { action: 'claim, without an answer', press: claim, answer: () => HttpResponse.error(), says: 'Could not save that you parked here.' },
    { action: 'report', press: report, answer: refused('DUPLICATE_REPORT'), says: 'You have already reported this spot for this reason.' },
    { action: 'report, without an answer', press: report, answer: () => HttpResponse.error(), says: 'Could not submit report.' },
  ])('tells it once, at the action: $action', async ({ press, answer, says }) => {
    const toasts = (['showError', 'showInfo'] as const).map((kind) =>
      vi.spyOn(toast, kind).mockImplementation(() => undefined),
    );
    useSpotHandlers();
    serveActiveSession(null);
    server.use(
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/verify`, answer),
      http.post(`${API_BASE}/parking/spots/${SPOT_ID}/claim`, answer),
      http.post(`${API_BASE}/moderation/reports`, answer),
    );
    renderSpotDetail();

    await press(userEvent.setup());

    expect(await screen.findByRole('alert')).toHaveTextContent(says);
    for (const shown of toasts) expect(shown).not.toHaveBeenCalled();
  });
});

describe('SpotDetailPage report of an ended spot (D-P6)', () => {
  it('says that the spot ended and still takes the report', async () => {
    useSpotHandlers();
    serveSpotWith({ status: 'EXPIRED', viewerOwnsSpot: false });
    let reports = 0;
    server.use(
      http.post(`${API_BASE}/moderation/reports`, () => {
        reports += 1;
        return HttpResponse.json(apiErrorBody('SPOT_REPORT_WINDOW_CLOSED', 'Too late'), { status: 409 });
      }),
    );
    renderSpotDetail();
    const user = userEvent.setup();

    expect(
      await screen.findByText(
        'This spot has ended. If something was wrong, you can still report it within 24 hours after it ended.',
      ),
    ).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('What is wrong with this spot?'), 'WRONG_LOCATION');
    await user.click(screen.getByRole('button', { name: 'Report this spot' }));

    expect(await screen.findByText('This spot ended too long ago to be reported.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('SPOT_REPORT_WINDOW_CLOSED');
    expect(reports).toBe(1);
  });

  it('starts an empty report for another spot opened from this page', async () => {
    const other = `${SPOT_ID.slice(0, -1)}7`;
    useSpotHandlers();
    server.use(
      http.get(`${API_BASE}/parking/spots/:id`, ({ params }) =>
        HttpResponse.json({ ...spot, id: params.id, viewerOwnsSpot: false }),
      ),
    );
    const { router } = renderSpotDetail();
    fireEvent.change(await screen.findByLabelText('Details (optional)'), { target: { value: 'Wrong street' } });

    await act(() => router.navigate(`/spots/${other}`));

    expect(await screen.findByLabelText('Details (optional)')).toHaveValue('');
  });

  it('keeps the report form when the spot ends while the page is open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      useSpotHandlers();
      let reads = 0;
      server.use(
        http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => {
          reads += 1;
          return reads === 1
            ? HttpResponse.json({ ...spot, viewerOwnsSpot: false })
            : HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Spot not found'), { status: 404 });
        }),
      );
      renderSpotDetail();
      fireEvent.change(await screen.findByLabelText('Details (optional)'), { target: { value: 'Wrong street' } });

      await act(async () => {
        vi.advanceTimersByTime(31_000);
      });

      expect(await screen.findByRole('heading', { name: 'Spot not found' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Report this spot' })).toBeEnabled();
      expect(screen.getByText(/^This spot has ended\. If something was wrong/)).toBeInTheDocument();
      expect(screen.getByLabelText('Details (optional)')).toHaveValue('Wrong street');
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers no report on a spot that was never loaded, or that is the viewer’s own', async () => {
    useMySpots([ownSpot(spot)]);
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () =>
        HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Spot not found'), { status: 404 }),
      ),
    );
    renderSpotDetail();

    expect(await screen.findByRole('heading', { name: 'Spot not found' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Report this spot' })).not.toBeInTheDocument();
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
