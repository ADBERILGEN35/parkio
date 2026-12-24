import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { NetworkError } from '@parkio/api-client';
import { parkingKeys } from '@/data/keys';
import { createMobileQueryClient } from '@/providers/query-client';
import { ToastProvider } from '@/providers/ToastProvider';
import { parkingApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SpotActions } from '../SpotActions';

jest.mock('@/services/api', () => ({
  parkingApi: { getMySpots: jest.fn(), verifySpot: jest.fn(), claimSpot: jest.fn() },
  moderationApi: { createReport: jest.fn() },
}));

const SPOT_ID = '0b8f6c3a-0000-4000-8000-000000000001';
const claimSpot = parkingApi.claimSpot as jest.Mock;

describe('SpotActions when a claim fails', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (parkingApi.getMySpots as jest.Mock).mockResolvedValue([]);
    claimSpot.mockRejectedValue(new NetworkError());
  });
  afterEach(() => act(() => onlineManager.setOnline(true)));

  async function confirmClaim() {
    const client = createMobileQueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    renderWithProviders(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <SpotActions spotId={SPOT_ID} variant="bar" />
        </ToastProvider>
      </QueryClientProvider>,
    );
    fireEvent.press(await screen.findByText('Buraya park ettim'));
    fireEvent.press(screen.getAllByText('Buraya park ettim')[1]);
    return invalidate;
  }

  // TanStack's default paused the claim and sent it when the connection came back.
  it('fails at once while offline and sends nothing on reconnect', async () => {
    act(() => onlineManager.setOnline(false));
    await confirmClaim();

    await waitFor(() => expect(screen.queryByText('Bu yeri aldığınızı işaretleyin')).not.toBeOnTheScreen());
    expect(claimSpot).toHaveBeenCalledTimes(1);

    await act(async () => {
      onlineManager.setOnline(true);
      await Promise.resolve();
    });
    expect(claimSpot).toHaveBeenCalledTimes(1);
  });

  it('loads the spot again, which may have been taken', async () => {
    const invalidate = await confirmClaim();
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: parkingKeys.spot(SPOT_ID) }),
    );
  });
});
