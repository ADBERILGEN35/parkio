import { screen } from '@testing-library/react-native';
import type { Spot } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';
import { tr } from '@/i18n/translations';
import { parkingApi } from '@/services/api';
import MySpotsScreen from '../../../../app/(main)/(tabs)/my-spots';
import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: 'spot-rejected' }),
  useFocusEffect: jest.fn(),
}));

jest.mock('@/services/api', () => ({
  parkingApi: {
    getMySpots: jest.fn(),
    getSpot: jest.fn(),
  },
}));

jest.mock('@/features/spots/useSpotPhoto', () => ({ useSpotPhoto: () => ({ data: null }) }));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/spots/SpotActions', () => ({ SpotActions: () => null }));

const getMySpots = parkingApi.getMySpots as jest.Mock;
const getSpot = parkingApi.getSpot as jest.Mock;

function rejectedSpot(overrides: Partial<Spot> = {}): Spot {
  return {
    id: 'spot-rejected',
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: 'Kıbrıs Şehitleri yan sokağı, Alsancak',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'REJECTED',
    expiresAt: null,
    createdAt: '2026-06-13T10:00:00Z',
    updatedAt: '2026-06-13T11:00:00Z',
    ownerUserId: 'owner-1',
    confidenceScore: 10,
    verificationCount: 0,
    filledReportCount: 0,
    ...overrides,
  };
}

/**
 * #667: a refusal in the review queue is no decision about the owner, so there is nothing to appeal.
 * The decision about a spot that was live is one (rejectionFollowUp.test.tsx).
 */
describe('a rejected spot offers no appeal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getSpot.mockRejectedValue(new Error('not public'));
  });

  it('in My Spots', async () => {
    getMySpots.mockResolvedValue([rejectedSpot()]);
    renderWithProviders(<MySpotsScreen />);

    expect(await screen.findByText('Kıbrıs Şehitleri yan sokağı, Alsancak')).toBeTruthy();
    expect(screen.queryByLabelText('İtiraz et')).toBeNull();
  });

  // The refusal notice sends the driver here for the reason.
  it.each([
    ['the reason', { code: 'INDOOR_SCENE', source: 'AI_POLICY' }, tr['rejection.codes.INDOOR_SCENE']],
    [
      'the neutral sentence, not the text of the server, for a code it does not know',
      { code: 'FUTURE_CODE', source: 'AI_POLICY', message: 'internal text' },
      tr['rejection.codes.UNKNOWN'],
    ],
    ['the way to it when the list has no decision', null, tr['mySpots.seeReason']],
  ])('My Spots shows %s on the card and in its name', async (_what, rejection, text) => {
    getMySpots.mockResolvedValue([rejectedSpot({ rejection } as Partial<Spot>)]);
    renderWithProviders(<MySpotsScreen />);

    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByRole('button', { name: new RegExp(`^Kıbrıs.*${text}`) })).toBeTruthy();
  });

  it('My Spots gives no reason for a spot that was not refused', async () => {
    getMySpots.mockResolvedValue([rejectedSpot({ status: 'EXPIRED' })]);
    renderWithProviders(<MySpotsScreen />);

    expect(await screen.findByText('Kıbrıs Şehitleri yan sokağı, Alsancak')).toBeTruthy();
    expect(screen.queryByText(tr['mySpots.seeReason'])).toBeNull();
  });

  it('on the detail of a rejection without structured metadata', async () => {
    getMySpots.mockResolvedValue([rejectedSpot()]);
    renderWithProviders(<SpotDetailScreen />);

    // The address is the title and the location line.
    expect((await screen.findAllByText('Kıbrıs Şehitleri yan sokağı, Alsancak')).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('İtiraz et')).toBeNull();
  });

  // RVP-M1: the score is the community's trust in the spot (1.0 until somebody reports it).
  it('does not call the trust in the spot the confidence of the photo check', async () => {
    getMySpots.mockResolvedValue([
      rejectedSpot({
        confidenceScore: 1,
        rejection: {
          code: 'CLEARLY_UNRELATED_CONTENT',
          source: 'AI_POLICY',
          rejectedAt: '2026-06-13T11:00:00Z',
          rejectedBy: null,
          policyVersion: null,
        },
      }),
    ]);
    renderWithProviders(<SpotDetailScreen />);

    expect(await screen.findByTestId('moderation-decision-card')).toBeTruthy();
    expect(screen.queryByText('AI güveni')).toBeNull();
  });

  it('on the detail of a moderator rejection', async () => {
    getMySpots.mockResolvedValue([
      rejectedSpot({
        rejection: {
          code: 'MODERATOR_REJECTED',
          source: 'MODERATOR',
          rejectedAt: '2026-06-13T11:00:00Z',
          rejectedBy: null,
          policyVersion: null,
        },
      }),
    ]);
    renderWithProviders(<SpotDetailScreen />);

    // The address is the title and the location line.
    expect((await screen.findAllByText('Kıbrıs Şehitleri yan sokağı, Alsancak')).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('İtiraz et')).toBeNull();
  });
});
