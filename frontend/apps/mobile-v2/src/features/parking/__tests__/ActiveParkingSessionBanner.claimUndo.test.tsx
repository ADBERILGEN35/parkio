import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { NetworkError } from '@parkio/api-client';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { tr } from '@/i18n/translations';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { parkingKeys } from '@/data/keys';
import { formatClock } from '@/lib/time';
import { useAuthStore } from '@/state/authStore';
import { ActiveParkingSessionBanner } from '../ActiveParkingSessionBanner';
import * as api from '@/services/api';
import { recordServerDate, resetServerClock } from '@/services/serverClock';
import { trackParkingSessionEnded } from '@/services/spaTelemetry';

const mockToast = jest.fn();
jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: mockToast }),
}));

jest.mock('@/services/spaTelemetry', () => ({
  ...jest.requireActual('@/services/spaTelemetry'),
  trackParkingSessionEnded: jest.fn(),
}));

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
    getParkingSessionHistory: jest.fn(),
  },
}));

const FAKE_NOW = '2026-07-21T09:02:00.000Z';
const SPOT_ID = '0b8f6c3a-0000-4000-8000-000000000001';
const UNDO_UNTIL = '2026-07-21T09:05:00.000Z';

const claimRecord = {
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'ACTIVE' as const,
  parkingSource: 'COMMUNITY' as const,
  startedAt: '2026-07-21T09:00:00.000Z',
  endedAt: null,
  latitude: 41.0082,
  longitude: 28.9784,
  estimatedFee: null,
  lastConfirmedAt: '2026-07-21T09:00:00.000Z',
  completionType: null,
  spotId: SPOT_ID,
  claimUndoableUntil: UNDO_UNTIL,
};

function renderBanner() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false },
    },
  });
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 393, height: 852 },
          insets: { top: 47, left: 0, right: 0, bottom: 34 },
        }}
      >
        <ThemeProvider>
          <LocaleProvider>
            <QueryClientProvider client={client}>{children}</QueryClientProvider>
          </LocaleProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    );
  }
  return { ...render(<ActiveParkingSessionBanner />, { wrapper: Wrapper }), client, invalidate };
}

async function openCancelConfirm() {
  await waitFor(() => expect(screen.getByText(tr['parkingSession.cancel.cta'])).toBeTruthy());
  fireEvent.press(screen.getByText(tr['parkingSession.cancel.cta']));
  await waitFor(() =>
    expect(screen.getByText(tr['parkingSession.cancel.confirmTitle'])).toBeTruthy(),
  );
}

async function openCompleteConfirm() {
  fireEvent.press(await screen.findByText(tr['parkingSession.complete.cta']));
  await waitFor(() =>
    expect(screen.getByText(tr['parkingSession.complete.confirmTitle'])).toBeTruthy(),
  );
}

/** A server that gives the spot back on "I left" too (SA-1) answers CANCELLED inside the window. */
function completeAnswers(status: 'COMPLETED' | 'CANCELLED', claimUndoResult: unknown) {
  (api.parkingApi.completeParkingSession as jest.Mock).mockImplementation(async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(null);
    return {
      ...claimRecord,
      status,
      endedAt: FAKE_NOW,
      completionType: 'MANUAL' as const,
      claimUndoableUntil: null,
      claimUndoResult,
    };
  });
}

function cancelAnswers(claimUndoResult: unknown) {
  (api.parkingApi.cancelParkingSession as jest.Mock).mockImplementation(async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(null);
    return {
      ...claimRecord,
      status: 'CANCELLED' as const,
      endedAt: FAKE_NOW,
      completionType: 'MANUAL' as const,
      claimUndoableUntil: null,
      claimUndoResult,
    };
  });
}

/** D-H3 (C6): cancelling the record of a claim inside its window takes the claim back. */
describe('ActiveParkingSessionBanner for the record of a claim', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: new Date(FAKE_NOW) });
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'a@b.c', displayName: 'A', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
  });

  afterEach(() => {
    cleanup();
    resetServerClock();
    jest.useRealTimers();
  });

  it('says until when a cancel reopens the spot, and says so in the confirmation', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(claimRecord);
    renderBanner();
    await waitFor(() => expect(screen.getByTestId('active-parking-claim-undo')).toBeTruthy());
    expect(
      screen.getByText(
        tr['parkingSession.claimUndo.until'].replace('{time}', formatClock(UNDO_UNTIL)),
      ),
    ).toBeTruthy();
    await openCancelConfirm();
    expect(screen.getByText(tr['parkingSession.cancel.confirmBodyUndo'])).toBeTruthy();
    expect(screen.queryByText(tr['parkingSession.cancel.confirmBody'])).toBeNull();
  });

  it('says the spot stays taken once the window has closed', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue({
      ...claimRecord,
      claimUndoableUntil: '2026-07-21T09:01:00.000Z',
    });
    renderBanner();
    await openCancelConfirm();
    expect(screen.queryByTestId('active-parking-claim-undo')).toBeNull();
    expect(screen.getByText(tr['parkingSession.cancel.confirmBodyStaysTaken'])).toBeTruthy();
  });

  it('keeps today’s text for a record that claimed no spot', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue({
      ...claimRecord,
      parkingSource: 'MANUAL',
      spotId: null,
      claimUndoableUntil: null,
    });
    renderBanner();
    await openCancelConfirm();
    expect(screen.queryByTestId('active-parking-claim-undo')).toBeNull();
    expect(screen.getByText(tr['parkingSession.cancel.confirmBody'])).toBeTruthy();
  });

  it('tells the driver the spot is open again and refreshes it', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(claimRecord);
    cancelAnswers('SPOT_REOPENED');
    const { invalidate, client } = renderBanner();
    await openCancelConfirm();
    fireEvent.press(screen.getByText(tr['parkingSession.cancel.confirmCta']));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(tr['parkingSession.cancel.spotReopened'], 'success'),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.spot(SPOT_ID) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.nearbyRoot() });

    // No claim of it is offered again (`SpotActions` reads this), however late the spot is opened.
    await act(async () => jest.advanceTimersByTimeAsync(6 * 60_000));
    expect(client.getQueryData(parkingKeys.spotGivenBack(SPOT_ID))).toBe(true);
  });

  it('tells the driver the spot stays taken', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(claimRecord);
    cancelAnswers('SPOT_STAYS_TAKEN');
    const { client } = renderBanner();
    await openCancelConfirm();
    fireEvent.press(screen.getByText(tr['parkingSession.cancel.confirmCta']));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(tr['parkingSession.cancel.spotStaysTaken'], 'neutral'),
    );
    expect(client.getQueryData(parkingKeys.spotGivenBack(SPOT_ID))).toBeUndefined();
  });

  it('says nothing about the spot when the answer does not say', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(claimRecord);
    cancelAnswers(null);
    renderBanner();
    await openCancelConfirm();
    fireEvent.press(screen.getByText(tr['parkingSession.cancel.confirmCta']));
    await waitFor(() => expect(api.parkingApi.cancelParkingSession).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('active-parking-session')).not.toBeOnTheScreen());
    expect(mockToast).not.toHaveBeenCalledWith(
      expect.stringContaining('Park yeri'),
      expect.anything(),
    );
  });
  // Review N2: a lost cancel answer whose reconcile finds the record ended said nothing about the
  // spot and left it as it was.
  it('reads what cancelling did from the history when the answer is lost, and refreshes the spot', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(claimRecord);
    (api.parkingApi.cancelParkingSession as jest.Mock).mockImplementation(async () => {
      (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(null);
      throw new NetworkError('lost');
    });
    (api.parkingApi.getParkingSessionHistory as jest.Mock).mockResolvedValue({
      items: [
        {
          ...claimRecord,
          status: 'CANCELLED',
          endedAt: FAKE_NOW,
          completionType: 'MANUAL',
          claimUndoableUntil: null,
          claimUndoResult: 'SPOT_REOPENED',
        },
      ],
      nextCursor: null,
    });
    const { invalidate } = renderBanner();
    await openCancelConfirm();
    fireEvent.press(screen.getByText(tr['parkingSession.cancel.confirmCta']));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(tr['parkingSession.cancel.spotReopened'], 'success'),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.spot(SPOT_ID) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.nearbyRoot() });
  });

  describe('ended with "I left"', () => {
    it('says before it, inside the window, that the spot opens again and the points go back', async () => {
      (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(claimRecord);
      renderBanner();
      await openCompleteConfirm();
      expect(screen.getByText(tr['parkingSession.complete.confirmBodyUndo'])).toBeTruthy();
      expect(tr['parkingSession.complete.confirmBodyUndo']).toContain('yeniden açılır');
      expect(tr['parkingSession.complete.confirmBodyUndo']).toContain('puanlar geri alınır');
    });

    it.each([
      ['the window has closed', { claimUndoableUntil: '2026-07-21T09:01:00.000Z' }],
      ['the spot cannot be given back', { claimUndoableUntil: null }],
      ['the record claimed no spot', { parkingSource: 'MANUAL', spotId: null, claimUndoableUntil: null }],
    ])('asks as before when %s', async (_when, change) => {
      (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue({ ...claimRecord, ...change });
      renderBanner();
      await openCompleteConfirm();
      expect(screen.getByText(tr['parkingSession.complete.confirmBody'])).toBeTruthy();
    });

    it.each([
      ['SPOT_REOPENED', 'parkingSession.cancel.spotReopened', 'success'],
      ['SPOT_STAYS_TAKEN', 'parkingSession.cancel.spotStaysTaken', 'neutral'],
    ] as const)('says what happened to the spot and counts a cancelled record (%s)', async (result, key, tone) => {
      (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(claimRecord);
      completeAnswers('CANCELLED', result);
      const { invalidate } = renderBanner();
      await openCompleteConfirm();
      fireEvent.press(screen.getByText(tr['parkingSession.complete.confirmCta']));
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith(tr[key], tone));
      expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.spot(SPOT_ID) });
      expect((trackParkingSessionEnded as jest.Mock).mock.calls).toEqual([['cancelled']]);
    });

    it('says nothing about the spot for a completed record, as an older server answers', async () => {
      (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(claimRecord);
      completeAnswers('COMPLETED', null);
      renderBanner();
      await openCompleteConfirm();
      fireEvent.press(screen.getByText(tr['parkingSession.complete.confirmCta']));
      await waitFor(() =>
        expect((trackParkingSessionEnded as jest.Mock).mock.calls).toEqual([['completed']]),
      );
      expect(mockToast).not.toHaveBeenCalled();
    });
  });

  // Review N1: the window is the server's. The server said 09:02 in its last answer.
  describe('with a phone clock that is wrong', () => {
    const MINUTE = 60_000;

    it('still offers the undo, and says until when on the phone clock, when the phone runs 10 minutes fast', async () => {
      recordServerDate(new Date(FAKE_NOW).toUTCString());
      jest.setSystemTime(Date.parse(FAKE_NOW) + 10 * MINUTE);
      (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(claimRecord);
      renderBanner();
      await waitFor(() => expect(screen.getByTestId('active-parking-claim-undo')).toBeTruthy());
      const onPhone = new Date(Date.now() + 3 * MINUTE).toISOString();
      expect(
        screen.getByText(tr['parkingSession.claimUndo.until'].replace('{time}', formatClock(onPhone))),
      ).toBeTruthy();
      await openCancelConfirm();
      expect(screen.getByText(tr['parkingSession.cancel.confirmBodyUndo'])).toBeTruthy();
    });

    it('closes the undo when the server window ends, when the phone runs 10 minutes slow', async () => {
      recordServerDate(new Date(FAKE_NOW).toUTCString());
      jest.setSystemTime(Date.parse(FAKE_NOW) - 10 * MINUTE);
      (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(claimRecord);
      renderBanner();
      await waitFor(() => expect(screen.getByTestId('active-parking-claim-undo')).toBeTruthy());

      act(() => {
        jest.advanceTimersByTime(4 * MINUTE);
      });

      await waitFor(() => expect(screen.queryByTestId('active-parking-claim-undo')).not.toBeOnTheScreen());
      await openCancelConfirm();
      expect(screen.getByText(tr['parkingSession.cancel.confirmBodyStaysTaken'])).toBeTruthy();
    });
  });
});
