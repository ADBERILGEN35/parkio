import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { ForbiddenError, NetworkError, NotFoundError, ServerError, TimeoutError } from '@parkio/api-client';
import { createMobileQueryClient } from '@/providers/query-client';
import { ToastProvider } from '@/providers/ToastProvider';
import { moderationApi, parkingApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import { tr } from '@/i18n/translations';
import { SpotActions } from '../SpotActions';

jest.mock('@/services/api', () => ({
  parkingApi: {
    getMySpots: jest.fn(),
    verifySpot: jest.fn(),
    claimSpot: jest.fn(),
    getActiveParkingSession: jest.fn(),
  },
  moderationApi: { createReport: jest.fn() },
}));

const SPOT_ID = '0b8f6c3a-0000-4000-8000-000000000001';
const POSITION = { latitude: 38.4192, longitude: 27.1287 };
const verifySpot = parkingApi.verifySpot as jest.Mock;
const claimSpot = parkingApi.claimSpot as jest.Mock;
const getActive = parkingApi.getActiveParkingSession as jest.Mock;
const createReport = moderationApi.createReport as jest.Mock;

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: '0b8f6c3a-0000-4000-8000-0000000000c1',
    status: 'ACTIVE',
    parkingSource: 'COMMUNITY',
    startedAt: '2026-12-09T10:00:00Z',
    endedAt: null,
    latitude: POSITION.latitude,
    longitude: POSITION.longitude,
    estimatedFee: null,
    lastConfirmedAt: '2026-12-09T10:00:00Z',
    completionType: null,
    ...overrides,
  };
}

function renderActions(onClaimed = jest.fn()) {
  renderWithProviders(
    <QueryClientProvider client={createMobileQueryClient()}>
      <ToastProvider>
        <SpotActions spotId={SPOT_ID} variant="bar" position={POSITION} onClaimed={onClaimed} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return onClaimed;
}

describe('SpotActions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (parkingApi.getMySpots as jest.Mock).mockResolvedValue([]);
  });

  describe('when the claim answer is lost', () => {
    beforeEach(() => {
      // An answer that a failed case did not use would go to the next one.
      getActive.mockReset();
    });
    afterEach(() => act(() => onlineManager.setOnline(true)));

    async function confirmClaim(onClaimed: jest.Mock) {
      renderActions(onClaimed);
      fireEvent.press(await screen.findByText('Buraya park ettim'));
      fireEvent.press(screen.getAllByText('Buraya park ettim')[1]);
    }

    const apiBody = (code: string) => ({
      code,
      message: code,
      traceId: 'trace-test',
      timestamp: '2026-12-09T10:00:00Z',
    });

    it('reports success when the server started a new session at this spot', async () => {
      claimSpot.mockRejectedValue(new TimeoutError('slow'));
      getActive.mockResolvedValueOnce(null).mockResolvedValueOnce(session());
      const onClaimed = jest.fn();
      await confirmClaim(onClaimed);
      await waitFor(() => expect(onClaimed).toHaveBeenCalledTimes(1));
      expect(await screen.findByText('İyi park etmeler! +10 puan')).toBeTruthy();
    });

    it('does not count a session that was already active before the claim', async () => {
      claimSpot.mockRejectedValue(new TimeoutError('slow'));
      getActive.mockResolvedValue(session());
      const onClaimed = jest.fn();
      await confirmClaim(onClaimed);
      await waitFor(() => expect(getActive).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByText('Bu yeri aldığınızı işaretleyin')).not.toBeOnTheScreen());
      expect(onClaimed).not.toHaveBeenCalled();
    });

    it('reports the error when the new session is somewhere else', async () => {
      claimSpot.mockRejectedValue(new NetworkError());
      getActive
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(session({ latitude: 38.5, parkingSource: 'MANUAL' }));
      const onClaimed = jest.fn();
      await confirmClaim(onClaimed);
      await waitFor(() => expect(getActive).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByText('Bu yeri aldığınızı işaretleyin')).not.toBeOnTheScreen());
      expect(onClaimed).not.toHaveBeenCalled();
    });

    it.each([
      [502, 'UNKNOWN_ERROR'],
      [503, 'SERVICE_UNAVAILABLE'],
      [503, 'UNKNOWN_ERROR'],
      [504, 'GATEWAY_TIMEOUT'],
    ])('checks after a gateway that gave up on the service (%s %s)', async (status, code) => {
      claimSpot.mockRejectedValue(new ServerError(status, apiBody(code)));
      getActive.mockResolvedValueOnce(null).mockResolvedValueOnce(session());
      const onClaimed = jest.fn();
      await confirmClaim(onClaimed);
      await waitFor(() => expect(onClaimed).toHaveBeenCalledTimes(1));
    });

    it('checks once the phone is back online when the connection dropped during the claim', async () => {
      claimSpot.mockImplementation(async () => {
        onlineManager.setOnline(false);
        throw new NetworkError();
      });
      getActive.mockResolvedValueOnce(null).mockResolvedValueOnce(session());
      const onClaimed = jest.fn();
      await confirmClaim(onClaimed);
      await waitFor(() => expect(claimSpot).toHaveBeenCalledTimes(1));
      expect(getActive).toHaveBeenCalledTimes(1);
      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(onClaimed).toHaveBeenCalledTimes(1));
    });

    it('sends the claim without a check when the session cannot be read first', async () => {
      getActive.mockRejectedValueOnce(new NetworkError()).mockResolvedValue(session());
      claimSpot.mockRejectedValue(new TimeoutError('slow'));
      const onClaimed = jest.fn();
      await confirmClaim(onClaimed);
      await waitFor(() => expect(claimSpot).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByText('Bu yeri aldığınızı işaretleyin')).not.toBeOnTheScreen());
      expect(getActive).toHaveBeenCalledTimes(1);
      expect(onClaimed).not.toHaveBeenCalled();
    });

    it('does not wait long for the session before sending the claim', async () => {
      jest.useFakeTimers();
      try {
        getActive.mockImplementation(
          (signal?: AbortSignal) =>
            new Promise((_resolve, reject) =>
              signal?.addEventListener('abort', () => reject(new Error('aborted'))),
            ),
        );
        claimSpot.mockResolvedValue({});
        const onClaimed = jest.fn();
        await confirmClaim(onClaimed);
        await act(async () => {
          jest.advanceTimersByTime(4_000);
        });
        expect(claimSpot).not.toHaveBeenCalled();
        await act(async () => {
          jest.advanceTimersByTime(1_500);
        });
        expect(claimSpot).toHaveBeenCalledTimes(1);
        await act(async () => {
          jest.runOnlyPendingTimers();
        });
        expect(onClaimed).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('does not look for a new session after a refusal', async () => {
      // The gateway turned it away before the service saw it.
      claimSpot.mockRejectedValue(new ServerError(503, apiBody('USER_STATUS_UNAVAILABLE')));
      getActive.mockResolvedValue(null);
      const onClaimed = jest.fn();
      await confirmClaim(onClaimed);
      await waitFor(() => expect(screen.queryByText('Bu yeri aldığınızı işaretleyin')).not.toBeOnTheScreen());
      // Only the reading taken before the claim was sent.
      expect(getActive).toHaveBeenCalledTimes(1);
      expect(onClaimed).not.toHaveBeenCalled();
    });
  });

  it('sends one verification for repeated taps while the first is on its way', async () => {
    let resolve: (value: unknown) => void = () => {};
    verifySpot.mockImplementation(() => new Promise((r) => (resolve = r)));
    renderActions();
    fireEvent.press(await screen.findByText('Doğrula'));
    fireEvent.press(screen.getByLabelText('Dolu'));
    fireEvent.press(screen.getByLabelText('Dolu'));
    fireEvent.press(screen.getByLabelText('Müsait'));
    await waitFor(() => expect(verifySpot).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(verifySpot).toHaveBeenCalledTimes(1);
    await act(async () => resolve({}));
  });

  it('limits the report note to what the server accepts and shows the count', async () => {
    renderActions();
    fireEvent.press(await screen.findByLabelText('Bildir'));
    fireEvent.press(screen.getByLabelText('Spam'));
    const note = screen.getByPlaceholderText('Kısaca ne gördüğünüzü yazın…');
    expect(note.props.maxLength).toBe(1000);
    fireEvent.changeText(note, 'Synthetic');
    expect(screen.getByText('9 / 1000')).toBeTruthy();
  });

  it('keeps the typed report note when sending fails', async () => {
    createReport.mockRejectedValue(new NetworkError());
    renderActions();
    fireEvent.press(await screen.findByLabelText('Bildir'));
    fireEvent.press(screen.getByLabelText('Spam'));
    fireEvent.changeText(screen.getByPlaceholderText('Kısaca ne gördüğünüzü yazın…'), 'Synthetic note');
    fireEvent.press(screen.getByText('Bildir'));
    expect(
      await screen.findAllByText('Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.'),
    ).not.toHaveLength(0);
    expect(createReport).toHaveBeenCalledTimes(1);
    expect(screen.getByDisplayValue('Synthetic note')).toBeTruthy();
    expect(screen.getByText('Bildir')).toBeTruthy();
  });

  it.each([
    ['the spot is gone', new NotFoundError(reportBody('SPOT_NOT_FOUND')), tr['apiError.SPOT_NOT_FOUND']],
    ['the server refuses this report', new ForbiddenError(reportBody('FORBIDDEN')), tr['spot.report.forbidden']],
  ])('closes the report and says why when %s, without offering the same report again', async (_case, error, message) => {
    createReport.mockRejectedValue(error);
    renderActions();
    fireEvent.press(await screen.findByLabelText('Bildir'));
    fireEvent.press(screen.getByLabelText('Spam'));
    fireEvent.changeText(screen.getByPlaceholderText('Kısaca ne gördüğünüzü yazın…'), 'Synthetic note');
    fireEvent.press(screen.getByText('Bildir'));
    await waitFor(() => expect(screen.queryByPlaceholderText('Kısaca ne gördüğünüzü yazın…')).not.toBeOnTheScreen());
    expect(createReport).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(message)).toBeTruthy();
  });
});

function reportBody(code: string) {
  return { code, message: 'refused', traceId: 'trace-test', timestamp: '2026-12-09T10:00:00Z' };
}

/** D-H2 / D-B1 (C6, C4): what the claim answer and a report do to the spot. */
describe('SpotActions claim answer and report effect', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (parkingApi.getMySpots as jest.Mock).mockResolvedValue([]);
  });

  it('hands the claim answer to the screen, so it can show the claimer view', async () => {
    getActive.mockResolvedValue(null);
    const answer = { id: SPOT_ID, status: 'FILLED', parkingSessionId: session().id };
    claimSpot.mockResolvedValue(answer);
    const onClaimed = renderActions();
    fireEvent.press(await screen.findByText('Buraya park ettim'));
    fireEvent.press(screen.getAllByText('Buraya park ettim')[1]);
    await waitFor(() => expect(onClaimed).toHaveBeenCalledWith(answer));
  });

  it('says in the verify sheet that a report puts a warning on the spot', async () => {
    renderWithProviders(
      <QueryClientProvider client={createMobileQueryClient()}>
        <ToastProvider>
          <SpotActions spotId={SPOT_ID} variant="bar" />
        </ToastProvider>
      </QueryClientProvider>,
    );
    fireEvent.press(await screen.findByText('Doğrula'));
    expect(
      screen.getByText(`${tr['spot.verifySheet.hint']} ${tr['spot.verifySheet.reportEffect']}`),
    ).toBeTruthy();
  });

  it('says a second report takes a warned spot off the map', async () => {
    renderWithProviders(
      <QueryClientProvider client={createMobileQueryClient()}>
        <ToastProvider>
          <SpotActions spotId={SPOT_ID} variant="bar" communityWarning="MAYBE_TAKEN" />
        </ToastProvider>
      </QueryClientProvider>,
    );
    fireEvent.press(await screen.findByText('Doğrula'));
    expect(
      screen.getByText(`${tr['spot.verifySheet.hint']} ${tr['spot.verifySheet.reportEffectWarned']}`),
    ).toBeTruthy();
  });
});
