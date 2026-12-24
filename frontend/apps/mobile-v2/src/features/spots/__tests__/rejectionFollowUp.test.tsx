import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { NotFoundError } from '@parkio/api-client';
import type { CaseAboutMe, Spot, SpotRejection } from '@parkio/types';
import { useShareSessionStore } from '@/features/share/shareSessionStore';
import { writeJson } from '@/services/jsonStore';
import { moderationApi, parkingApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import MySpotsScreen from '../../../../app/(main)/(tabs)/my-spots';
import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

const mockSpotId = '0b8f6c3a-0000-4000-8000-000000000001';
const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: mockSpotId }),
  useFocusEffect: jest.fn(),
}));
jest.mock('@/services/api', () => ({
  parkingApi: { getMySpots: jest.fn(), getSpot: jest.fn() },
  moderationApi: { getCasesAboutMe: jest.fn() },
}));
jest.mock('@/features/spots/useSpotPhoto', () => ({ useSpotPhoto: () => ({ data: null }) }));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/spots/SpotActions', () => ({ SpotActions: () => null }));

const getMySpots = parkingApi.getMySpots as jest.Mock;
const getCases = moderationApi.getCasesAboutMe as jest.Mock;

function rejection(source: SpotRejection['source'], code: SpotRejection['code']): SpotRejection {
  return { code, source, rejectedAt: '2026-06-13T11:00:00Z', rejectedBy: null, policyVersion: null };
}
const BY_CHECK = rejection('AI_POLICY', 'IMAGE_TOO_DARK');
const BY_MODERATOR = rejection('MODERATOR', 'MANUAL_MODERATOR_REJECTION');

function refusedSpot(reason: SpotRejection | null): Spot {
  return {
    id: mockSpotId,
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: 'Synthetic street 1',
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
    confidenceScore: 0.5,
    verificationCount: 0,
    filledReportCount: 0,
    rejection: reason,
  };
}

const decision: CaseAboutMe = {
  id: '0b8f6c3a-0000-4000-8000-0000000000c1',
  reason: 'FAKE_PHOTO',
  resolutionAction: 'REJECT',
  resolvedAt: '2026-06-13T11:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'PARKING_SPOT',
  spotId: mockSpotId,
  appealDeadline: '2026-07-13T11:00:00Z',
};

const SHARE_AGAIN = 'Aynı yeri yeni bir fotoğrafla yeniden paylaşabilirsiniz.';
const SCREENS = [
  ['My Spots', MySpotsScreen],
  ['the spot page', SpotDetailScreen],
] as const;

/** What the driver who shared a refused spot can do next. */
describe.each(SCREENS)('a refused spot in %s', (_name, Screen) => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await writeJson('locale', 'tr');
    (parkingApi.getSpot as jest.Mock).mockRejectedValue(
      new NotFoundError({ code: 'SPOT_NOT_FOUND', message: '', traceId: 'trace-test', timestamp: '2026-06-13T14:00:00Z' }),
    );
    getCases.mockResolvedValue([decision]);
    useShareSessionStore.getState().end();
  });

  // PG-3 (D-B4): the driver who shared the same photo again was refused at the last step.
  it('leads to a share with a new photo after the automatic check', async () => {
    getMySpots.mockResolvedValue([refusedSpot(BY_CHECK)]);
    renderWithProviders(<Screen />);

    expect(await screen.findByText(SHARE_AGAIN)).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('link', { name: 'Park yeri paylaş' }));
    expect(mockPush.mock.calls).toEqual([[{ pathname: '/(main)/share', params: { source: 'camera' } }]]);
    // Closing the share comes back to the driver's own spots.
    expect(useShareSessionStore.getState()).toMatchObject({
      active: true,
      origin: 'my-spots',
      returnTo: '/(main)/(tabs)/my-spots',
    });
    expect(getCases).not.toHaveBeenCalled();
  });

  it('says it in English too', async () => {
    await writeJson('locale', 'en');
    getMySpots.mockResolvedValue([refusedSpot(BY_CHECK)]);
    renderWithProviders(<Screen />);

    expect(await screen.findByText('You can share the same place again with a new photo.')).toBeOnTheScreen();
    expect(screen.getByRole('link', { name: 'Share a spot' })).toBeOnTheScreen();
  });

  // PG-11: the owner of a spot that was taken off the map saw neither why nor that it can be appealed.
  it('says why a moderator took a live spot down, and where to appeal', async () => {
    getMySpots.mockResolvedValue([refusedSpot(BY_MODERATOR)]);
    renderWithProviders(<Screen />);

    expect(await screen.findByText('Gerekçe: Sahte fotoğraf.')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('link', { name: 'Bu karara itiraz et' }));
    expect(mockPush.mock.calls).toEqual([[`/(main)/reports?caseId=${decision.id}`]]);
    expect(screen.queryByText(/Yayını sona erdikten sonra/)).toBeNull();
    expect(screen.queryByText(SHARE_AGAIN)).toBeNull();
  });

  // The review queue's own reason says why a person looked, not why that person refused the spot.
  it.each(['SOMETHING_NEW', 'AI_UNCERTAIN'])('only links to a decision with the reason %s that cannot be appealed', async (reason) => {
    getMySpots.mockResolvedValue([refusedSpot(BY_MODERATOR)]);
    getCases.mockResolvedValue([{ ...decision, reason, appealable: false, appealStatus: 'REJECTED' }]);
    renderWithProviders(<Screen />);

    expect(await screen.findByRole('link', { name: 'Kararı gör' })).toBeOnTheScreen();
    expect(screen.queryByText(/^Gerekçe/)).toBeNull();
  });

  // A refusal in the review queue names no owner: there is no decision about the driver to appeal.
  it('offers nothing when a moderator refused a spot that was never live', async () => {
    getMySpots.mockResolvedValue([refusedSpot(BY_MODERATOR)]);
    getCases.mockResolvedValue([]);
    renderWithProviders(<Screen />);

    await waitFor(() => expect(getCases).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.getAllByText('Synthetic street 1').length).toBeGreaterThan(0);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each([
    ['a move to a new policy', rejection('SYSTEM_MIGRATION', 'LEGACY_POLICY_RESET')],
    ['an older answer without the decision', null],
  ])('asks nothing and offers nothing after %s', async (_case, reason) => {
    getMySpots.mockResolvedValue([refusedSpot(reason)]);
    renderWithProviders(<Screen />);

    expect((await screen.findAllByText('Synthetic street 1')).length).toBeGreaterThan(0);
    await act(async () => {});
    expect(getCases).not.toHaveBeenCalled();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
