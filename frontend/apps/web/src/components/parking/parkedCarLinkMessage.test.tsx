import type { ParkingSessionResponse } from '@parkio/types';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { Route, Routes } from 'react-router-dom';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { AppToaster } from '@/components/AppToaster';
import { AccountCard } from '@/pages/profile/AccountCard';
import { ParkingHistoryCard } from '@/pages/profile/ParkingHistoryCard';
import { API_BASE, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs } from '@/test/utils';
import { ActiveParkingSessionDetails } from './ActiveParkingSessionDetails';

const running: ParkingSessionResponse = {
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
const ended: ParkingSessionResponse = {
  ...running,
  status: 'COMPLETED',
  endedAt: '2026-07-25T11:00:00.000Z',
  completionType: 'MANUAL',
};
const nextUser = {
  id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
  email: 'other@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};

const controls: { control: string; shows: ReactNode; share: string }[] = [
  {
    control: 'the parked car',
    shows: <ActiveParkingSessionDetails session={running} onFocusCar={() => undefined} />,
    share: 'active-parking-share',
  },
  { control: 'the parking history', shows: <ParkingHistoryCard />, share: 'parking-history-share' },
];

/** The map link names the place of the car. */
const carPlace = () => screen.queryByText(/mlat=38\.42/);
/** Longer than a message takes to appear, or to leave. Not in `act`, which would hold both back until it ends. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 600));

describe('the message with the map link to the parked car', () => {
  let runtime: WebAppRuntime;
  let user: ReturnType<typeof userEvent.setup>;
  /** Ends the browser's own share sheet without having shared; `undefined` while none is offered. */
  let failShare: (() => void) | undefined;

  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    user = userEvent.setup();
    failShare = undefined;
    // After the set-up above, which brings a clipboard that works.
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    server.use(
      http.get(`${API_BASE}/users/me`, () => delay('infinite')),
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () => delay('infinite')),
      http.get(`${API_BASE}/parking/sessions/history`, () =>
        HttpResponse.json({ items: [ended], nextCursor: null }),
      ),
      http.post(`${API_BASE}/auth/logout`, () => HttpResponse.json({ revoked: true })),
    );
  });
  afterEach(() => {
    toast.dismiss();
    delete (navigator as { clipboard?: Clipboard }).clipboard;
    delete (navigator as { share?: Navigator['share'] }).share;
  });

  function show(control: ReactNode) {
    renderWithProviders(
      <Routes>
        <Route path="/profile" element={<>{control}<AccountCard /></>} />
        <Route path="/login" element={<div>Login page</div>} />
      </Routes>,
      { runtime, initialEntries: ['/profile'] },
    );
    render(<AppToaster />);
  }

  function signInNextAccount() {
    // The next account's own data is not answered.
    server.use(http.get(`${API_BASE}/parking/sessions/history`, () => delay('infinite')));
    return runtime.authSession.signIn(
      async () => ({ accessToken: 'other-access-token', user: nextUser }) as never,
    );
  }

  it.each(controls)('goes with the sign-out, and "Signed out." stays: $control', async ({ shows, share }) => {
    show(shows);
    await user.click(await screen.findByTestId(share));
    await waitFor(() => expect(carPlace()).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByText('Signed out.')).toBeInTheDocument();
    await waitFor(() => expect(carPlace()).toBeNull());
    // Nor does the next account's sign-in take that one away.
    await act(async () => {
      await signInNextAccount();
    });
    await settle();
    expect(screen.getByText('Signed out.')).toBeInTheDocument();
  });

  it.each<{ how: string; leave: () => unknown }>([
    { how: 'the session ends without a sign-out here', leave: () => runtime.authSession.destroyLocalSession() },
    { how: 'another account takes the place of this one', leave: signInNextAccount },
  ])('goes when $how', async ({ leave }) => {
    show(controls[0]!.shows);
    await user.click(await screen.findByTestId(controls[0]!.share));
    await waitFor(() => expect(carPlace()).toBeInTheDocument());

    await act(async () => {
      await leave();
    });

    await waitFor(() => expect(carPlace()).toBeNull());
  });

  it('stays while the same account is signed in, also over a change of its session', async () => {
    show(controls[0]!.shows);
    await user.click(await screen.findByTestId(controls[0]!.share));
    await waitFor(() => expect(carPlace()).toBeInTheDocument());

    act(() => {
      const { user: signedIn, setSession } = runtime.authStore.getState();
      setSession('newer-access-token', { ...signedIn!, roles: ['USER', 'MODERATOR'] });
    });
    await settle();

    expect(carPlace()).toBeInTheDocument();
  });

  it.each(
    controls.flatMap((control) => [
      { ...control, then: 'nobody is signed in', signIn: false },
      { ...control, then: 'another account is signed in', signIn: true },
    ]),
  )('is not shown when sharing fails after the sign-out and $then: $control', async ({ shows, share, signIn }) => {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: () =>
        new Promise((_resolve, reject) => {
          failShare = () => reject(new Error('No target took it.'));
        }),
    });
    show(shows);
    await user.click(await screen.findByTestId(share));
    await waitFor(() => expect(failShare).toBeDefined());

    await act(async () => {
      await runtime.authSession.logout();
      if (signIn) await signInNextAccount();
    });
    failShare!();
    await settle();

    expect(carPlace()).toBeNull();
  });
});
