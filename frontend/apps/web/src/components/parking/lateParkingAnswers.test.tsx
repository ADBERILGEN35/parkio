import type { ParkingSessionHistoryResponse, ParkingSessionResponse, PublicSpot } from '@parkio/types';
import type { InfiniteData } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { useAuthStore } from '@/auth/store';
import { WithdrawSpot } from '@/components/product/WithdrawSpot';
import { useClaimSpotMutation, useVerifySpotMutation } from '@/data/hooks/useParkingMutations';
import { parkingKeys } from '@/data/keys';
import { PARKING_SESSION_HISTORY_PAGE_SIZE } from '@/data/query-options/parking';
import { clearUserSessionQueries } from '@/data/sessionQueryCache';
import { ParkHereAtFacilityButton } from '@/features/parked-car';
import * as toast from '@/lib/toast';
import { ParkingHistoryCard } from '@/pages/profile/ParkingHistoryCard';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs } from '@/test/utils';
import { ActiveParkingSessionDetails } from './ActiveParkingSessionDetails';
import { ParkHereStartControl } from './ParkHereStartControl';

const FACILITY_ID = '33333333-3333-4333-8333-333333333333';
const SPOT_ID = '44444444-4444-4444-8444-444444444444';

/** Where the first account's car stands. */
const firstRecord: ParkingSessionResponse = {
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
/** Cancelling is offered at once, without asking first whether the car is still there. */
const confirmedToday: ParkingSessionResponse = { ...firstRecord, lastConfirmedAt: '2026-07-26T10:00:00.000Z' };
const firstEnded: ParkingSessionResponse = {
  ...firstRecord,
  status: 'COMPLETED',
  endedAt: '2026-07-25T11:00:00.000Z',
  completionType: 'MANUAL',
};
const nextRecord: ParkingSessionResponse = {
  ...firstRecord,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  latitude: 41.01,
  longitude: 28.97,
};
const spot: PublicSpot = {
  id: SPOT_ID,
  mediaId: '22222222-2222-4222-8222-222222222222',
  latitude: 38.42,
  longitude: 27.14,
  addressText: null,
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  expiresAt: '2026-07-25T12:00:00.000Z',
  createdAt: '2026-07-25T10:00:00.000Z',
  updatedAt: '2026-07-25T10:00:00.000Z',
  viewerOwnsSpot: true,
};
/** Only the driver who took the spot is told of the record. */
const claimedByFirst: PublicSpot = {
  ...spot,
  status: 'FILLED',
  parkingSessionId: firstRecord.id,
  claimUndoableUntil: '2026-07-25T10:10:00.000Z',
  viewerOwnsSpot: false,
};
const history = (item: ParkingSessionResponse): InfiniteData<ParkingSessionHistoryResponse> => ({
  pages: [{ items: [item], nextCursor: null }],
  pageParams: [undefined],
});

function Claim() {
  const { mutate } = useClaimSpotMutation(SPOT_ID);
  return <button onClick={() => mutate()}>claim</button>;
}
function Verify() {
  const { mutate } = useVerifySpotMutation(SPOT_ID);
  return <button onClick={() => mutate({ result: 'FILLED' })}>verify</button>;
}

type User = ReturnType<typeof userEvent.setup>;

interface LateAction {
  control: ReactNode;
  send: { method: 'post' | 'delete'; path: string };
  press: (user: User) => Promise<void>;
  answer: () => Response;
}

const pressTestIds =
  (...ids: string[]) =>
  async (user: User) => {
    for (const id of ids) await user.click(await screen.findByTestId(id));
  };
const record = `/parking/sessions/${firstRecord.id}`;
const card = (session: ParkingSessionResponse) => (
  <ActiveParkingSessionDetails session={session} onFocusCar={() => undefined} />
);

const actions = {
  'park here': {
    control: <ParkHereStartControl />,
    send: { method: 'post', path: '/parking/sessions' },
    press: pressTestIds('park-here-cta'),
    answer: () => HttpResponse.json(firstRecord, { status: 201 }),
  },
  'park at a car park': {
    control: <ParkHereAtFacilityButton facilityId={FACILITY_ID} latitude={38.42} longitude={27.14} />,
    send: { method: 'post', path: '/parking/sessions' },
    press: pressTestIds('park-here-at-facility'),
    answer: () => HttpResponse.json(firstRecord, { status: 201 }),
  },
  'still parked': {
    control: card(firstRecord),
    send: { method: 'post', path: `${record}/confirm-active` },
    press: pressTestIds('active-parking-still-parked'),
    answer: () => HttpResponse.json(firstRecord),
  },
  leave: {
    control: card(firstRecord),
    send: { method: 'post', path: `${record}/complete` },
    press: pressTestIds('active-parking-already-left', 'active-parking-confirm-stale-leave'),
    answer: () => HttpResponse.json(firstEnded),
  },
  cancel: {
    control: card(confirmedToday),
    send: { method: 'post', path: `${record}/cancel` },
    press: pressTestIds('active-parking-cancel', 'active-parking-confirm-cancel'),
    answer: () => HttpResponse.json({ ...firstEnded, status: 'CANCELLED' }),
  },
  'delete a record': {
    control: <ParkingHistoryCard />,
    send: { method: 'delete', path: record },
    press: pressTestIds('parking-history-delete', 'parking-history-confirm-delete'),
    answer: () => new HttpResponse(null, { status: 204 }),
  },
  'delete the history': {
    control: <ParkingHistoryCard />,
    send: { method: 'delete', path: '/parking/sessions/history' },
    press: pressTestIds('parking-history-delete-all', 'parking-history-confirm-delete-all'),
    answer: () => new HttpResponse(null, { status: 204 }),
  },
  'claim a spot': {
    control: <Claim />,
    send: { method: 'post', path: `/parking/spots/${SPOT_ID}/claim` },
    press: async (user) => user.click(screen.getByRole('button', { name: 'claim' })),
    answer: () => HttpResponse.json(claimedByFirst),
  },
  'verify a spot': {
    control: <Verify />,
    send: { method: 'post', path: `/parking/spots/${SPOT_ID}/verify` },
    press: async (user) => user.click(screen.getByRole('button', { name: 'verify' })),
    answer: () => HttpResponse.json({ ...spot, status: 'FILLED', viewerOwnsSpot: false }),
  },
  'withdraw a spot': {
    control: <WithdrawSpot spot={{ ...spot, endReason: null }} focusAfter={() => null} />,
    send: { method: 'post', path: `/parking/spots/${SPOT_ID}/withdraw` },
    press: pressTestIds('withdraw-spot', 'withdraw-spot-yes'),
    answer: () => HttpResponse.json({ ...spot, status: 'EXPIRED', endReason: 'WITHDRAWN_BY_OWNER' }),
  },
} satisfies Record<string, LateAction>;

type ActionName = keyof typeof actions;
const states = [
  { state: 'left', leave: true },
  { state: 'still open', leave: false },
];
const cases = (names: ActionName[]) =>
  names.flatMap((name) => states.map((state) => ({ name, ...state })));

/** What the next account has read by the time the answer arrives. */
const nextAccounts: [readonly unknown[], unknown][] = [
  [parkingKeys.activeSession(), nextRecord],
  [
    parkingKeys.sessionHistory(PARKING_SESSION_HISTORY_PAGE_SIZE),
    history({ ...firstEnded, id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }),
  ],
  [parkingKeys.spot(SPOT_ID), spot],
  [parkingKeys.nearby({ lat: 38.42, lng: 27.14 }), [spot]],
  [parkingKeys.mySpots(), [spot]],
];

describe('a parking action answered after another account has signed in', () => {
  let runtime: WebAppRuntime;
  let writes: string[];
  const noteWrite = ({ request }: { request: Request }) => {
    if (request.method !== 'GET') writes.push(`${request.method} ${request.url.replace(API_BASE, '')}`);
  };

  beforeEach(() => {
    // More than 24 h after the record was confirmed, so the card asks whether the car is still there.
    vi.setSystemTime(new Date('2026-07-26T12:00:00.000Z'));
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showInfo').mockImplementation(() => undefined);
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (success: PositionCallback) =>
          success({ coords: { latitude: 38.42, longitude: 27.14 } } as GeolocationPosition),
      },
    });
    writes = [];
    server.events.on('request:start', noteWrite);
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
      http.get(`${API_BASE}/parking/sessions/history`, () =>
        HttpResponse.json({ items: [firstEnded], nextCursor: null }),
      ),
      http.post(`${API_BASE}/places/recents/parking`, () => HttpResponse.json({}, { status: 201 })),
    );
  });
  afterEach(() => {
    server.events.removeListener('request:start', noteWrite);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Shows the control; `leave`: only while its account is signed in, as the routes do. */
  function render(control: ReactNode, leave: boolean) {
    const accountId = runtime.authStore.getState().user?.id;
    function Page() {
      const signedIn = useAuthStore((state) => state.user?.id === accountId);
      return signedIn || !leave ? control : null;
    }
    renderWithProviders(<Page />, { runtime });
  }

  /** The first account signs out, and another one signs in and reads its own data. */
  function signInNextAccount(readAgain: () => Promise<Response | undefined>) {
    // A reload that is answered would hide a wrong write by replacing it.
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, async () => (await readAgain()) ?? HttpResponse.error()),
      http.get(`${API_BASE}/parking/sessions/history`, () => delay('infinite')),
    );
    act(() => {
      runtime.authStore.getState().clearSession();
      runtime.authStore.getState().setSession('other-access-token', {
        id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
        email: 'other@parkio.dev',
        status: 'ACTIVE',
        roles: ['USER'],
      });
      void clearUserSessionQueries(runtime.queryClient);
      for (const [key, data] of nextAccounts) runtime.queryClient.setQueryData(key, data);
    });
  }

  async function answerLate(
    { control, send, press, answer }: LateAction,
    leave: boolean,
    readAgain: () => Promise<Response | undefined> = async () => {
      await delay('infinite');
      return undefined;
    },
  ) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http[send.method](`${API_BASE}${send.path}`, async () => {
        await released;
        return answer();
      }),
    );
    render(control, leave);
    await press(userEvent.setup());
    await waitFor(() => expect(writes).toHaveLength(1));
    signInNextAccount(readAgain);
    release();
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  function expectNothingOfIt() {
    for (const [key, data] of nextAccounts) expect.soft(runtime.queryClient.getQueryData(key)).toEqual(data);
    expect.soft(toast.showSuccess).not.toHaveBeenCalled();
    expect.soft(toast.showError).not.toHaveBeenCalled();
    expect.soft(toast.showInfo).not.toHaveBeenCalled();
    // The action itself, and nothing sent after it in the next account's name.
    expect.soft(writes).toHaveLength(1);
    // A control that stays can be used again.
    expect.soft(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect.soft(screen.queryAllByRole('button').filter((button) => button.hasAttribute('disabled'))).toEqual([]);
  }

  it.each(cases(Object.keys(actions) as ActionName[]))(
    "leaves nothing in the next account's data and says nothing: $name, control $state",
    async ({ name, leave }) => {
      await answerLate(actions[name], leave);
      expectNothingOfIt();
    },
  );

  it.each(
    cases([
      'park here',
      'park at a car park',
      'still parked',
      'leave',
      'cancel',
      'delete a record',
      'delete the history',
      'withdraw a spot',
    ]),
  )(
    'says nothing when it failed: $name, control $state',
    async ({ name, leave }) => {
      const answer = () => HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Failed.'), { status: 500 });
      await answerLate({ ...actions[name], answer }, leave);
      expectNothingOfIt();
    },
  );

  it.each([
    { name: 'park here', message: 'Sign in again to start a parking session.' },
    { name: 'park at a car park', message: "Couldn't save parking. Try again." },
    { name: 'delete a record', message: "Couldn't delete that parking record. Try again." },
    { name: 'delete the history', message: "Couldn't delete parking history. Try again." },
  ] satisfies { name: ActionName; message: string }[])(
    'still says that it failed when the server has ended the session: $name',
    async ({ name, message }) => {
      const { control, send, press } = actions[name];
      server.use(
        http[send.method](`${API_BASE}${send.path}`, () =>
          HttpResponse.json(apiErrorBody('UNAUTHORIZED', 'Unauthorized'), { status: 401 }),
        ),
        http.post(`${API_BASE}/auth/refresh-token`, () =>
          HttpResponse.json(apiErrorBody('REFRESH_TOKEN_INVALID', 'Ended.'), { status: 401 }),
        ),
      );
      render(control, true);
      await press(userEvent.setup());

      await waitFor(() => expect(toast.showError).toHaveBeenCalledWith(message));
      expect(runtime.authStore.getState().user).toBeNull();
    },
  );

  // Another record runs, or this one had ended already: the control then asks for the running record.
  const refusal = (name: ActionName) =>
    apiErrorBody(name.startsWith('park') ? 'ACTIVE_PARKING_SESSION_EXISTS' : 'PARKING_SESSION_NOT_ACTIVE', 'Refused.');

  it.each(cases(['park here', 'park at a car park', 'still parked', 'leave', 'cancel']))(
    "keeps the next account's parked car when the action was refused and the reload fails: $name, control $state",
    async ({ name, leave }) => {
      const answer = () => HttpResponse.json(refusal(name), { status: 409 });
      const readAgain = vi.fn(async () => undefined);
      await answerLate({ ...actions[name], answer }, leave, readAgain);
      expectNothingOfIt();
      expect(readAgain).not.toHaveBeenCalled();
    },
  );

  it.each([
    ...cases(['park here', 'park at a car park', 'still parked', 'leave', 'cancel']).map((one) => ({ ...one, answer: 'refused' })),
    ...cases(['leave', 'cancel']).map((one) => ({ ...one, answer: 'lost' })),
  ])(
    'says nothing, and keeps their parked car, when they sign in during that reload: $name, $answer, control $state',
    async ({ name, answer, leave }) => {
      const { control, send, press } = actions[name];
      const reload = vi.fn();
      server.use(
        http[send.method](`${API_BASE}${send.path}`, () =>
          answer === 'lost' ? HttpResponse.error() : HttpResponse.json(refusal(name), { status: 409 }),
        ),
        http.get(`${API_BASE}/parking/sessions/active`, async () => {
          reload();
          await delay('infinite');
        }),
      );
      render(control, leave);
      await press(userEvent.setup());
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      signInNextAccount(async () => undefined);
      await new Promise((resolve) => setTimeout(resolve, 200));

      expectNothingOfIt();
    },
  );

  it.each(states)('does not say what became of a claim that ended without an answer, control $state', async ({ leave }) => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = vi.fn();
    server.use(
      http.post(`${API_BASE}${record}/cancel`, () => HttpResponse.error()),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${API_BASE}/parking/sessions/history`, async () => {
        read();
        await released;
        return HttpResponse.json({ items: [{ ...firstEnded, status: 'CANCELLED' }], nextCursor: null });
      }),
    );
    render(card({ ...confirmedToday, spotId: SPOT_ID }), leave);
    await actions.cancel.press(userEvent.setup());
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    signInNextAccount(async () => undefined);
    release();
    await new Promise((resolve) => setTimeout(resolve, 200));

    expectNothingOfIt();
  });

  it("does not ask in the next account's name whether the first one's spot was taken back", async () => {
    const asked = vi.fn();
    server.use(
      http.get(`${API_BASE}/parking/my-spots/${SPOT_ID}`, () => {
        asked();
        return HttpResponse.json({ ...spot, status: 'EXPIRED', endReason: 'WITHDRAWN_BY_OWNER' });
      }),
    );
    await answerLate({ ...actions['withdraw a spot'], answer: () => HttpResponse.error() }, false);

    expect(asked).not.toHaveBeenCalled();
    expectNothingOfIt();
  });

  it('does not ask the next account where the first one parked', async () => {
    let found!: PositionCallback;
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: (success: PositionCallback) => (found = success) },
    });
    render(<ParkHereStartControl />, false);
    await userEvent.setup().click(screen.getByTestId('park-here-cta'));
    signInNextAccount(async () => undefined);

    // Found only roughly: the control would show it on a map and ask.
    found({ coords: { latitude: 38.42, longitude: 27.14, accuracy: 1800 } } as GeolocationPosition);
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('park-here-cta')).toHaveAttribute('aria-busy', 'false');
  });

  it.each([
    ...states.map((state) => ({ ...state, place: 'a usable', latitude: 38.42 })),
    ...states.map((state) => ({ ...state, place: 'an unusable', latitude: Number.NaN })),
  ])('starts no record for the next account from $place location found late, control $state', async ({ leave, latitude }) => {
    let found!: PositionCallback;
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: (success: PositionCallback) => (found = success) },
    });
    render(<ParkHereStartControl />, leave);
    await userEvent.setup().click(screen.getByTestId('park-here-cta'));
    signInNextAccount(async () => undefined);

    found({ coords: { latitude, longitude: 27.14 } } as GeolocationPosition);
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(writes).toEqual([]);
    expect(runtime.queryClient.getQueryData(parkingKeys.activeSession())).toEqual(nextRecord);
    expect.soft(toast.showSuccess).not.toHaveBeenCalled();
    expect.soft(toast.showError).not.toHaveBeenCalled();
  });
});
