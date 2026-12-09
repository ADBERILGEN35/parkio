import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { NetworkError, ServerError, TimeoutError } from '@parkio/api-client';
import { createMobileQueryClient } from '@/providers/query-client';
import { ToastProvider } from '@/providers/ToastProvider';
import { moderationApi, parkingApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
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
    async function confirmClaim(onClaimed: jest.Mock) {
      renderActions(onClaimed);
      fireEvent.press(await screen.findByText('Park ettim'));
      fireEvent.press(screen.getByText('Buraya park ettim'));
    }

    it('reports success when the server started the session at this spot', async () => {
      claimSpot.mockRejectedValue(new TimeoutError('slow'));
      getActive.mockResolvedValue(session());
      const onClaimed = jest.fn();
      await confirmClaim(onClaimed);
      await waitFor(() => expect(onClaimed).toHaveBeenCalledTimes(1));
      expect(await screen.findByText('İyi park etmeler! +10 puan')).toBeTruthy();
    });

    it('reports the error when the active session is somewhere else', async () => {
      claimSpot.mockRejectedValue(new NetworkError());
      getActive.mockResolvedValue(session({ latitude: 38.5, parkingSource: 'MANUAL' }));
      const onClaimed = jest.fn();
      await confirmClaim(onClaimed);
      await waitFor(() => expect(getActive).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByText('Buraya park ettim')).toBeNull());
      expect(onClaimed).not.toHaveBeenCalled();
    });

    it('does not look for a session after a refusal', async () => {
      claimSpot.mockRejectedValue(new ServerError(503, {
        code: 'SERVICE_UNAVAILABLE',
        message: 'x',
        traceId: 'trace-test',
        timestamp: '2026-12-09T10:00:00Z',
      }));
      const onClaimed = jest.fn();
      await confirmClaim(onClaimed);
      await waitFor(() => expect(screen.queryByText('Buraya park ettim')).toBeNull());
      expect(getActive).not.toHaveBeenCalled();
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
});
