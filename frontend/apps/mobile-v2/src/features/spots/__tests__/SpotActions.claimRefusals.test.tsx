import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { ConflictError, RateLimitError } from '@parkio/api-client';
import { en, tr } from '@/i18n/translations';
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

const body = (code: string) => ({
  code,
  message: 'Server text that nobody reads',
  traceId: 'trace-test',
  timestamp: '2026-12-24T10:00:00Z',
});

function renderActions(client: QueryClient, spotId = SPOT_ID, variant: 'peek' | 'bar' = 'peek') {
  return renderWithProviders(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <SpotActions spotId={spotId} variant={variant} viewerOwnsSpot={false} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const claimButton = () => screen.queryByRole('button', { name: tr['spot.claim'] });

async function claim() {
  fireEvent.press(screen.getByRole('button', { name: tr['spot.claim'] }));
  fireEvent.press(screen.getAllByText(tr['spot.claim.confirmCta'])[1]);
  await waitFor(() => expect(claimSpot).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByText(tr['spot.claim.confirmTitle'])).not.toBeOnTheScreen());
}

/** SA-1: a claim that the server refuses for good, and one that it refuses for a while. */
describe('SpotActions when the server refuses a claim', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each(['peek', 'bar'] as const)(
    'offers no second claim of a spot that the driver gave back (%s)',
    async (variant) => {
      claimSpot.mockRejectedValue(new ConflictError(body('SPOT_ALREADY_GIVEN_BACK')));
      const client = createMobileQueryClient();
      const opened = renderActions(client, SPOT_ID, variant);
      await claim();

      await waitFor(() => expect(claimButton()).toBeNull());
      expect(screen.getByRole('button', { name: tr['spot.verify'] })).toBeTruthy();

      // Closed and opened again: the refusal is final, and the reason stands where the button was.
      opened.unmount();
      renderActions(client, SPOT_ID, variant);
      expect(claimButton()).toBeNull();
      expect(screen.getByText(tr['apiError.SPOT_ALREADY_GIVEN_BACK'])).toBeTruthy();
    },
  );

  it('still offers the claim of every other spot', async () => {
    claimSpot.mockRejectedValue(new ConflictError(body('SPOT_ALREADY_GIVEN_BACK')));
    const client = createMobileQueryClient();
    const opened = renderActions(client);
    await claim();
    await waitFor(() => expect(claimButton()).toBeNull());

    opened.unmount();
    renderActions(client, '0b8f6c3a-0000-4000-8000-000000000002');
    expect(claimButton()).toBeTruthy();
  });

  it('says that the limit is reached and when the next claim is possible, and keeps the button', async () => {
    claimSpot.mockRejectedValue(
      new RateLimitError(body('CLAIM_LIMIT_REACHED'), { retryAfterMs: 43 * 60_000 }),
    );
    renderActions(createMobileQueryClient());
    await claim();

    const wait = tr['common.error.retryAfterMinutes'].replace('{minutes}', '43');
    expect(await screen.findByText(`${tr['apiError.CLAIM_LIMIT_REACHED']} ${wait}`)).toBeTruthy();
    expect(claimButton()).toBeTruthy();
  });

  it('names no number that is a setting of the server', () => {
    for (const texts of [tr, en]) {
      expect(texts['apiError.CLAIM_LIMIT_REACHED']).not.toMatch(/\d/);
    }
  });
});
