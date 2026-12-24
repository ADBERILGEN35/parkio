import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ConflictError, NetworkError } from '@parkio/api-client';
import { parkingKeys } from '@/data/keys';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { useAuthStore } from '@/state/authStore';
import * as api from '@/services/api';
import { ActiveParkingSessionBanner } from '../ActiveParkingSessionBanner';
import { PARKING_SESSION_NOT_ACTIVE } from '../useTerminalParkingSession';

jest.mock('@/services/api', () => ({
  parkingApi: {
    getActiveParkingSession: jest.fn(),
    getParkingSessionLifecycleConfig: jest.fn(async () => ({
      confirmAfterMs: 86_400_000,
      reminder2AfterMs: 172_800_000,
      autoCompleteAfterMs: 259_200_000,
      confirmAfter: 'PT24H',
      reminder2After: 'PT48H',
      autoCompleteAfter: 'PT72H',
      remindersEnabled: true,
      autoCompleteEnabled: true,
    })),
    confirmActiveParkingSession: jest.fn(),
    completeParkingSession: jest.fn(),
    cancelParkingSession: jest.fn(),
  },
}));

const CONFIRM_ERROR = 'Hâlâ parkta olduğunuz onaylanamadı. Lütfen tekrar deneyin.';

/** An ACTIVE session last confirmed 25 hours ago: past the 24-hour confirm-after window. */
function staleSession() {
  const confirmedAt = new Date(Date.now() - 25 * 3_600_000).toISOString();
  return {
    id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
    status: 'ACTIVE' as const,
    parkingSource: 'MANUAL' as const,
    startedAt: confirmedAt,
    endedAt: null,
    latitude: 41.0082,
    longitude: 28.9784,
    estimatedFee: '125.50',
    lastConfirmedAt: confirmedAt,
    completionType: null,
  };
}

/** The server's refusal to confirm a session that has ended meanwhile. */
const hasEnded = () =>
  new ConflictError({
    code: PARKING_SESSION_NOT_ACTIVE,
    message: 'not active',
    traceId: 't1',
    timestamp: '2026-07-21T09:00:00Z',
  });

function renderBanner() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 393, height: 852 },
        insets: { top: 47, left: 0, right: 0, bottom: 34 },
      }}
    >
      <ThemeProvider>
        <LocaleProvider>
          <ToastProvider>
            <QueryClientProvider client={client}>{children}</QueryClientProvider>
          </ToastProvider>
        </LocaleProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
  return { ...render(<ActiveParkingSessionBanner />, { wrapper }), client };
}

/** "Hâlâ parkta" must not swallow a failed confirmation (#677). */
describe('ActiveParkingSessionBanner still parked', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'a@b.c', displayName: 'A', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
  });

  it('says so when the confirmation fails, and keeps the prompt for another try', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(staleSession());
    (api.parkingApi.confirmActiveParkingSession as jest.Mock).mockRejectedValueOnce(
      new NetworkError('offline'),
    );
    renderBanner();

    fireEvent.press(await screen.findByTestId('active-parking-still-parked'));

    expect(await screen.findByText(CONFIRM_ERROR)).toBeTruthy();
    expect(screen.getByTestId('active-parking-stale-confirm')).toBeTruthy();
    expect(screen.getByText('Hâlâ parkta')).toBeTruthy();
  });

  // MM-3 (D-P17): the way to the car stays open next to the question.
  it('leads to the car while the question is open; only ending and cancelling wait', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(staleSession());
    renderBanner();
    await screen.findByTestId('active-parking-stale-confirm');

    const actions = within(screen.getByTestId('active-parking-location-actions')).getAllByRole('button');
    expect(actions).toHaveLength(2);
    actions.forEach((action) => expect(action).toBeEnabled());
    expect(screen.queryByTestId('active-parking-leave')).toBeNull();
    expect(screen.queryByText('İptal')).toBeNull();
    expect(screen.getByText('Aracınız hâlâ burada park halinde mi?')).toBeTruthy();
  });

  it('clears a session that already ended without an error', async () => {
    // The session ended on the server: confirming it is refused, and it is gone from then on.
    let ended = false;
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockImplementation(async () =>
      ended ? null : staleSession(),
    );
    (api.parkingApi.confirmActiveParkingSession as jest.Mock).mockImplementationOnce(async () => {
      ended = true;
      throw hasEnded();
    });
    renderBanner();
    const stillParked = await screen.findByTestId('active-parking-still-parked');

    // The press starts an async clear and refetch; act lets them settle instead of a slow poll.
    await act(async () => {
      fireEvent.press(stillParked);
    });

    await waitFor(() => expect(screen.queryByTestId('active-parking-session')).not.toBeOnTheScreen());
    expect(screen.queryByText(CONFIRM_ERROR)).toBeNull();
  });

  // The request can outlast the session, and the next person on this phone pressed nothing.
  it.each<[string, () => unknown]>([
    ['the record', () => staleSession()],
    ['that the record has ended', () => Promise.reject(hasEnded())],
    ['a failure', () => Promise.reject(new NetworkError('offline'))],
  ])('leaves the next account alone when the answer comes after a change of account: %s', async (_case, answer) => {
    let arrive: () => void = () => undefined;
    const sent = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(staleSession());
    (api.parkingApi.confirmActiveParkingSession as jest.Mock).mockReturnValueOnce(sent.then(answer));
    const { client } = renderBanner();
    fireEvent.press(await screen.findByTestId('active-parking-still-parked'));
    expect(api.parkingApi.confirmActiveParkingSession).toHaveBeenCalledTimes(1);

    const carOfTheNext = {
      ...staleSession(),
      id: 'a0c3d1f0-0000-4000-8000-000000000002',
      latitude: 38.4237,
      longitude: 27.1428,
    };
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockReturnValue(new Promise(() => undefined));
    act(() => {
      useAuthStore.setState({
        user: { id: 'user-2', email: 'b@b.c', displayName: 'B', roles: ['USER'] } as never,
        sessionEpoch: 2,
      });
      client.setQueryData(parkingKeys.activeSession(), carOfTheNext);
    });
    await act(async () => {
      arrive();
      await new Promise((done) => setTimeout(done, 0));
    });

    expect(client.getQueryData(parkingKeys.activeSession())).toEqual(carOfTheNext);
    expect(screen.queryByText(CONFIRM_ERROR)).not.toBeOnTheScreen();
  });
});
