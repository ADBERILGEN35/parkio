import { screen, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { ForbiddenError, NotFoundError } from '@parkio/api-client';
import type { Spot } from '@parkio/types';
import { createMobileQueryClient } from '@/providers/query-client';
import { ToastProvider } from '@/providers/ToastProvider';
import { parkingApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import { tr } from '@/i18n/translations';
import { SpotActions } from '../SpotActions';

jest.mock('@/services/api', () => ({
  parkingApi: {
    getMySpots: jest.fn(),
    getMySpot: jest.fn(),
    verifySpot: jest.fn(),
    claimSpot: jest.fn(),
    getActiveParkingSession: jest.fn(),
  },
  moderationApi: { createReport: jest.fn() },
}));

const OLD_SPOT_ID = '0b8f6c3a-0000-4000-8000-000000000999';
const getMySpots = parkingApi.getMySpots as jest.Mock;
const getMySpot = parkingApi.getMySpot as jest.Mock;

function ownSpot(id: string): Spot {
  return { id, ownerUserId: '0b8f6c3a-0000-4000-8000-0000000000aa', status: 'ACTIVE' } as Spot;
}

/** The newest 200 of the caller's spots: the most the list holds. */
const FULL_LIST = Array.from({ length: 200 }, (_, index) =>
  ownSpot(`0b8f6c3a-0000-4000-8000-${String(index).padStart(12, '0')}`),
);

function renderActions() {
  renderWithProviders(
    <QueryClientProvider client={createMobileQueryClient()}>
      <ToastProvider>
        <SpotActions spotId={OLD_SPOT_ID} variant="bar" />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const notFound = () =>
  new NotFoundError({ code: 'SPOT_NOT_FOUND', message: 'x', traceId: 't', timestamp: '2026-12-09T10:00:00Z' });

const forbidden = () =>
  new ForbiddenError({ code: 'FORBIDDEN', message: 'x', traceId: 't', timestamp: '2026-12-09T10:00:00Z' });

describe('SpotActions ownership beyond the my-spots list', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows the owner view for an own spot older than the newest 200', async () => {
    getMySpots.mockResolvedValue(FULL_LIST);
    getMySpot.mockResolvedValue(ownSpot(OLD_SPOT_ID));
    renderActions();
    expect(await screen.findByText(tr['spot.ownSpotNote'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['spot.verify'])).not.toBeOnTheScreen();
    expect(getMySpot).toHaveBeenCalledWith(OLD_SPOT_ID, expect.anything());
  });

  it('offers the actions when the single read says the spot is not the caller’s', async () => {
    getMySpots.mockResolvedValue(FULL_LIST);
    getMySpot.mockRejectedValue(notFound());
    renderActions();
    await waitFor(() => expect(getMySpot).toHaveBeenCalled());
    expect(await screen.findByText(tr['spot.verify'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['spot.ownSpotNote'])).not.toBeOnTheScreen();
  });

  it('shows neither the owner view nor the actions while the list read is on its way', async () => {
    getMySpots.mockReturnValue(new Promise(() => undefined));
    renderActions();
    expect(await screen.findByTestId('spot-actions-pending')).toBeOnTheScreen();
    expect(screen.queryByText(tr['spot.verify'])).not.toBeOnTheScreen();
    expect(screen.queryByText(tr['spot.ownSpotNote'])).not.toBeOnTheScreen();
  });

  it('shows neither while the single read of an old spot is on its way', async () => {
    getMySpots.mockResolvedValue(FULL_LIST);
    getMySpot.mockReturnValue(new Promise(() => undefined));
    renderActions();
    await waitFor(() => expect(getMySpot).toHaveBeenCalled());
    expect(screen.getByTestId('spot-actions-pending')).toBeOnTheScreen();
    expect(screen.queryByText(tr['spot.verify'])).not.toBeOnTheScreen();
    expect(screen.queryByText(tr['spot.ownSpotNote'])).not.toBeOnTheScreen();
  });

  it('falls back to the actions when the list read fails', async () => {
    getMySpots.mockRejectedValue(forbidden());
    renderActions();
    expect(await screen.findByText(tr['spot.verify'])).toBeOnTheScreen();
    expect(screen.queryByTestId('spot-actions-pending')).not.toBeOnTheScreen();
    expect(screen.queryByText(tr['spot.ownSpotNote'])).not.toBeOnTheScreen();
  });

  it('falls back to the actions when the single read fails', async () => {
    getMySpots.mockResolvedValue(FULL_LIST);
    getMySpot.mockRejectedValue(forbidden());
    renderActions();
    await waitFor(() => expect(getMySpot).toHaveBeenCalled());
    expect(await screen.findByText(tr['spot.verify'])).toBeOnTheScreen();
    expect(screen.queryByTestId('spot-actions-pending')).not.toBeOnTheScreen();
  });

  it('does not ask again when the list is short enough to hold every spot', async () => {
    getMySpots.mockResolvedValue(FULL_LIST.slice(0, 3));
    renderActions();
    expect(await screen.findByText(tr['spot.verify'])).toBeOnTheScreen();
    expect(getMySpot).not.toHaveBeenCalled();
  });
});

/** C28 item 2: the spot answer's owner flag spares the reads of the caller's own spots. */
describe('SpotActions with the owner flag from the spot answer', () => {
  beforeEach(() => jest.clearAllMocks());

  function renderWithFlag(viewerOwnsSpot: boolean | null) {
    renderWithProviders(
      <QueryClientProvider client={createMobileQueryClient()}>
        <ToastProvider>
          <SpotActions spotId={OLD_SPOT_ID} variant="bar" viewerOwnsSpot={viewerOwnsSpot} />
        </ToastProvider>
      </QueryClientProvider>,
    );
  }

  it('offers the actions without reading the own spots when the flag is false', async () => {
    renderWithFlag(false);
    expect(await screen.findByText(tr['spot.verify'])).toBeOnTheScreen();
    expect(getMySpots).not.toHaveBeenCalled();
    expect(getMySpot).not.toHaveBeenCalled();
  });

  it('shows the owner view when the flag is true, even for a spot past the newest 200', async () => {
    getMySpots.mockResolvedValue(FULL_LIST.slice(0, 3));
    getMySpot.mockResolvedValue(ownSpot(OLD_SPOT_ID));
    renderWithFlag(true);
    expect(await screen.findByText(tr['spot.ownSpotNote'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['spot.verify'])).not.toBeOnTheScreen();
  });

  it('reads as before when the flag is null', async () => {
    getMySpots.mockResolvedValue(FULL_LIST.slice(0, 3));
    renderWithFlag(null);
    expect(await screen.findByText(tr['spot.verify'])).toBeOnTheScreen();
    expect(getMySpots).toHaveBeenCalled();
  });
});
