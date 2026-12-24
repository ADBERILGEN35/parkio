import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NetworkError, toParkioError } from '@parkio/api-client';
import { tr } from '@/i18n/translations';
const activeParkingSessionFixture = {
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'ACTIVE' as const,
  parkingSource: 'MANUAL' as const,
  startedAt: '2026-07-21T09:00:00Z',
  endedAt: null,
  latitude: 41.0082,
  longitude: 28.9784,
  estimatedFee: '125.50',
  lastConfirmedAt: '2026-07-25T10:00:00.000Z',
  completionType: null,
};

import { LocaleProvider } from '@/i18n/LocaleProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { parkingKeys } from '@/data/keys';
import { ActiveParkingSessionBanner } from '../ActiveParkingSessionBanner';
import * as api from '@/services/api';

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

function renderBanner(ui: ReactElement = <ActiveParkingSessionBanner />) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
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
  return { ...render(ui, { wrapper: Wrapper }), client };
}

describe('ActiveParkingSessionBanner', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows loading then hides for empty/null (204)', async () => {
    let resolve!: (value: null) => void;
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockReturnValueOnce(
      new Promise<null>((r) => {
        resolve = r;
      }),
    );

    renderBanner();
    expect(screen.getByLabelText('Aktif park oturumu yükleniyor…')).toBeTruthy();

    resolve(null);
    await waitFor(() => {
      expect(screen.queryByLabelText('Aktif park oturumu yükleniyor…')).not.toBeOnTheScreen();
      expect(screen.queryByTestId('active-parking-session')).not.toBeOnTheScreen();
      expect(screen.queryByText('Aktif park')).not.toBeOnTheScreen();
    });
  });

  it('renders active state without coordinates, UUID, or raw enums', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValueOnce(
      activeParkingSessionFixture,
    );

    renderBanner();

    await waitFor(() => {
      expect(screen.getByTestId('active-parking-session')).toBeTruthy();
      expect(screen.getByText('Aktif park')).toBeTruthy();
      expect(screen.getByText('Aktif')).toBeTruthy();
      expect(screen.getByText('Ayrıldım')).toBeTruthy();
      expect(screen.getByText('İptal')).toBeTruthy();
      expect(screen.getByTestId('active-parking-elapsed')).toBeTruthy();
    });

    expect(screen.queryByText(activeParkingSessionFixture.id)).toBeNull();
    expect(screen.queryByText('MANUAL')).toBeNull();
    expect(screen.queryByText(String(activeParkingSessionFixture.latitude))).toBeNull();
    expect(screen.queryByText(String(activeParkingSessionFixture.longitude))).toBeNull();
    expect(screen.queryByText(/ACTIVE_PARKING/)).toBeNull();
    expect(screen.queryByText(activeParkingSessionFixture.startedAt)).toBeNull();
  });

  it('shows retryable error and refetches without raw API text', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock)
      .mockRejectedValueOnce(new NetworkError('ECONNRESET secret-stack'))
      .mockResolvedValueOnce(activeParkingSessionFixture);

    renderBanner();

    await waitFor(() => {
      expect(screen.getByText('Aktif park oturumu alınamadı')).toBeTruthy();
      expect(screen.getByText('Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.')).toBeTruthy();
    });
    expect(screen.queryByText(/ECONNRESET/)).toBeNull();
    expect(screen.queryByText(/secret-stack/)).toBeNull();

    fireEvent.press(screen.getByText('Tekrar dene'));

    await waitFor(() => {
      expect(screen.getByTestId('active-parking-session')).toBeTruthy();
    });
    expect(api.parkingApi.getActiveParkingSession).toHaveBeenCalledTimes(2);
  });

  // CT-5: these are answers of the server; the phone is online.
  it.each([
    ["the gateway's 503 while parking-service restarts", {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Service unavailable.',
      traceId: 'trace-503',
      timestamp: '2026-12-24T00:00:00Z',
    }, 503],
    ["the proxy's 502 without a body while the gateway restarts", '', 502],
  ])('names the service, not the connection, for %s', async (_label, body, status) => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockRejectedValueOnce(toParkioError(status, body));

    renderBanner();

    await waitFor(() => expect(screen.getByText('Aktif park oturumu alınamadı')).toBeTruthy());
    expect(screen.getByText(tr['apiError.SERVICE_UNAVAILABLE'])).toBeTruthy();
    expect(screen.queryByText(tr['common.error.network'])).toBeNull();
  });

  // MM-2: weak signal in a garage is when the driver looks for the car.
  it('keeps the record and its actions when a later refresh fails, and says so', async () => {
    const getActive = api.parkingApi.getActiveParkingSession as jest.Mock;
    getActive.mockResolvedValue({
      ...activeParkingSessionFixture,
      lastConfirmedAt: new Date().toISOString(),
    });
    const { client } = renderBanner();
    await screen.findByTestId('active-parking-session');

    getActive.mockRejectedValue(new NetworkError('offline'));
    await act(async () => {
      await client.refetchQueries({ queryKey: parkingKeys.activeSession() });
    });

    expect(await screen.findByText('Aktif park oturumu alınamadı')).toBeTruthy();
    expect(screen.getByTestId('active-parking-session')).toBeTruthy();
    expect(screen.getByLabelText('Ayrıldım')).toBeEnabled();
    expect(
      within(screen.getByTestId('active-parking-location-actions')).getAllByRole('button')[0],
    ).toBeEnabled();

    getActive.mockResolvedValue({ ...activeParkingSessionFixture, lastConfirmedAt: new Date().toISOString() });
    fireEvent.press(screen.getByText('Tekrar dene'));
    await waitFor(() => expect(screen.queryByText('Aktif park oturumu alınamadı')).not.toBeOnTheScreen());
  });

  // #688: the gateway answers a rate-limited parking session request with 429 RATE_LIMITED, which is
  // not a lost connection.
  it('shows a rate-limited request as rate limiting, not as a network failure', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockRejectedValueOnce(
      toParkioError(429, {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Try again later.',
        traceId: 'trace-429',
        timestamp: '2026-11-30T10:00:00Z',
      }),
    );

    renderBanner();

    expect(await screen.findByText(tr['common.error.rateLimited'])).toBeTruthy();
    expect(screen.queryByText(tr['common.error.network'])).toBeNull();
    expect(screen.queryByText(/Too many requests/)).toBeNull();
  });

  it('keeps neighboring map chrome concepts intact when empty', async () => {
    (api.parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValueOnce(null);
    const { client } = renderBanner();
    await waitFor(() => {
      expect(screen.queryByTestId('active-parking-session')).not.toBeOnTheScreen();
    });
    // Empty null must not poison the sessions key with a fabricated object.
    expect(client.getQueryData(parkingKeys.activeSession())).toBeNull();
  });
});
