import { render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { Spot } from '@parkio/types';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { ToastProvider } from '@/providers/ToastProvider';
import { parkingApi } from '@/services/api';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { SpotActions } from '../SpotActions';

jest.mock('@/services/api', () => ({
  parkingApi: { getMySpots: jest.fn(), verifySpot: jest.fn(), claimSpot: jest.fn() },
  moderationApi: { createReport: jest.fn() },
}));

const SPOT_ID = '0b8f6c3a-0000-4000-8000-000000000001';

function ownSpot(id: string): Spot {
  return {
    id,
    mediaId: '0b8f6c3a-0000-4000-8000-000000000002',
    latitude: 38.4192,
    longitude: 27.1287,
    addressText: 'Konak',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    expiresAt: '2026-12-04T12:00:00Z',
    createdAt: '2026-12-04T10:00:00Z',
    updatedAt: '2026-12-04T10:00:00Z',
    ownerUserId: '0b8f6c3a-0000-4000-8000-0000000000aa',
    confidenceScore: 50,
    verificationCount: 0,
    filledReportCount: 0,
  };
}

function renderActions(variant: 'peek' | 'bar') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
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
  return render(<SpotActions spotId={SPOT_ID} variant={variant} />, { wrapper });
}

/**
 * #810: the map's spot sheet offered "Doğrula" and "Buraya park ettim" on the user's own spot, and
 * both end in OWNER_CANNOT_VERIFY / OWNER_CANNOT_CLAIM. The owner is told why instead.
 */
describe('SpotActions on the viewer’s own spot (#810)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each(['peek', 'bar'] as const)('replaces verify and claim with a note (%s)', async (variant) => {
    (parkingApi.getMySpots as jest.Mock).mockResolvedValue([ownSpot(SPOT_ID)]);

    renderActions(variant);

    expect(
      await screen.findByText(
        'Bu park yerini siz paylaştınız. Kendi paylaştığınız yeri doğrulayamaz veya alamazsınız.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Doğrula')).toBeNull();
    expect(screen.queryByText('Buraya park ettim')).toBeNull();
    // The server refuses a report of one's own spot.
    expect(screen.queryByLabelText('Bildir')).toBeNull();
  });

  // In two equal halves the claim label is cut off on a 360 pt screen.
  it.each(['peek', 'bar'] as const)('gives the longer claim label its own width in the %s row', async (variant) => {
    (parkingApi.getMySpots as jest.Mock).mockResolvedValue([]);
    renderActions(variant);
    const claim = StyleSheet.flatten((await screen.findByRole('button', { name: 'Buraya park ettim' })).props.style);
    expect(claim).toMatchObject({ flexGrow: 1, flexShrink: 1 });
    expect(claim).not.toHaveProperty('flex');
    expect(claim).not.toHaveProperty('flexBasis');
  });

  it('keeps verify and claim on a spot someone else shared', async () => {
    (parkingApi.getMySpots as jest.Mock).mockResolvedValue([
      ownSpot('0b8f6c3a-0000-4000-8000-0000000000ff'),
    ]);

    renderActions('peek');

    await waitFor(() => expect(parkingApi.getMySpots).toHaveBeenCalled());
    expect(await screen.findByText('Doğrula')).toBeTruthy();
    expect(screen.getByText('Buraya park ettim')).toBeTruthy();
    expect(
      screen.queryByText(
        'Bu park yerini siz paylaştınız. Kendi paylaştığınız yeri doğrulayamaz veya alamazsınız.',
      ),
    ).toBeNull();
  });
});
