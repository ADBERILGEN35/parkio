import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { FlatList, StyleSheet } from 'react-native';
import { NotFoundError } from '@parkio/api-client';
import type { CaseAboutMe, Spot } from '@parkio/types';
import { moderationApi, parkingApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import MySpotsScreen from '../../../../app/(main)/(tabs)/my-spots';
import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

const mockSpotId = '0b8f6c3a-0000-4000-8000-000000000001';
const OTHER_ID = '0b8f6c3a-0000-4000-8000-000000000002';
const mockPush = jest.fn();
const mockFocus: { effect?: () => (() => void) | void } = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: mockSpotId }),
  useFocusEffect: (effect: () => (() => void) | void) => {
    mockFocus.effect = effect;
  },
}));

jest.mock('@/services/api', () => ({
  parkingApi: { getMySpots: jest.fn(), getSpot: jest.fn() },
  moderationApi: { getCasesAboutMe: jest.fn() },
}));

jest.mock('@/features/spots/useSpotPhoto', () => ({ useSpotPhoto: () => ({ data: null }) }));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/spots/SpotActions', () => ({ SpotActions: () => null }));

const getMySpots = parkingApi.getMySpots as jest.Mock;
const getSpot = parkingApi.getSpot as jest.Mock;
const getCases = moderationApi.getCasesAboutMe as jest.Mock;

function spot(overrides: Partial<Spot> = {}): Spot {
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
    status: 'EXPIRED',
    expiresAt: '2026-06-13T12:00:00Z',
    createdAt: '2026-06-13T10:00:00Z',
    updatedAt: '2026-06-13T12:00:00Z',
    ownerUserId: 'owner-1',
    confidenceScore: 0.5,
    verificationCount: 0,
    filledReportCount: 0,
    ...overrides,
  };
}

const decision: CaseAboutMe = {
  id: '0b8f6c3a-0000-4000-8000-0000000000c1',
  reason: 'FAKE_PHOTO',
  resolutionAction: 'REJECT',
  resolvedAt: '2026-06-13T13:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'PARKING_SPOT',
  spotId: mockSpotId,
  appealDeadline: '2026-07-13T13:00:00Z',
};

const WITH_REASON = 'Yayını sona erdikten sonra bir moderatör bu yeri reddetti. Gerekçe: Sahte fotoğraf.';
const WITHOUT_REASON = 'Yayını sona erdikten sonra bir moderatör bu yeri reddetti.';
const DECISION_ROUTE = `/(main)/reports?caseId=${decision.id}`;

/** Such a spot stays EXPIRED or FILLED: only the decisions about the caller tell of the rejection. */
describe('a spot rejected after its listing ended', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getSpot.mockRejectedValue(
      new NotFoundError({ code: 'SPOT_NOT_FOUND', message: '', traceId: 'trace-test', timestamp: '2026-06-13T14:00:00Z' }),
    );
    getCases.mockResolvedValue([decision]);
  });

  it.each(['EXPIRED', 'FILLED'] as const)('says why in My Spots, and where to appeal (%s)', async (status) => {
    getMySpots.mockResolvedValue([
      spot({ status }),
      spot({ id: OTHER_ID, addressText: 'Synthetic street 2', status }),
    ]);
    renderWithProviders(<MySpotsScreen />);

    // Once: the other ended spot was not rejected.
    expect(await screen.findAllByTestId('late-rejection')).toHaveLength(1);
    expect(screen.getByText(WITH_REASON)).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('link', { name: 'Bu karara itiraz et' }));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith(DECISION_ROUTE);
  });

  it('says why on the spot page of its owner', async () => {
    getMySpots.mockResolvedValue([spot()]);
    renderWithProviders(<SpotDetailScreen />);

    expect(await screen.findByText(WITH_REASON)).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('link', { name: 'Bu karara itiraz et' }));
    expect(mockPush).toHaveBeenCalledWith(DECISION_ROUTE);
  });

  it('asks nothing for somebody else’s ended spot', async () => {
    getMySpots.mockResolvedValue([]);
    getSpot.mockResolvedValue({ ...spot(), viewerOwnsSpot: false });
    renderWithProviders(<SpotDetailScreen />);

    expect(await screen.findByText('Bu paylaşımın süresi doldu.')).toBeOnTheScreen();
    expect(getCases).not.toHaveBeenCalled();
    expect(screen.queryByTestId('late-rejection')).toBeNull();
  });

  it('links to the decision when it cannot be appealed any more', async () => {
    getMySpots.mockResolvedValue([spot()]);
    getCases.mockResolvedValue([{ ...decision, appealable: false, appealStatus: 'REJECTED' }]);
    renderWithProviders(<MySpotsScreen />);

    fireEvent.press(await screen.findByRole('link', { name: 'Kararı gör' }));
    expect(mockPush).toHaveBeenCalledWith(DECISION_ROUTE);
    expect(screen.queryByRole('link', { name: 'Bu karara itiraz et' })).toBeNull();
  });

  it.each(['AI_UNCERTAIN', 'SOMETHING_NEW'])('gives no reason it has no words for (%s)', async (reason) => {
    getMySpots.mockResolvedValue([spot()]);
    getCases.mockResolvedValue([{ ...decision, reason }]);
    renderWithProviders(<MySpotsScreen />);

    expect(await screen.findByText(WITHOUT_REASON)).toBeOnTheScreen();
  });

  it.each([
    ['an appeal took the decision back', { appealable: false, appealStatus: 'ACCEPTED' }],
    ['the decision is about the account', { targetType: 'USER', spotId: null }],
    ['the decision is one this build does not know', { resolutionAction: 'SOMETHING_NEW' }],
  ])('stays an ended spot when %s', async (_case, change) => {
    getMySpots.mockResolvedValue([spot()]);
    getCases.mockResolvedValue([{ ...decision, ...change }]);
    renderWithProviders(<MySpotsScreen />);

    expect(await screen.findByText('Synthetic street 1')).toBeOnTheScreen();
    await waitFor(() => expect(getCases).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.queryByTestId('late-rejection')).toBeNull();
  });

  it('keeps the list as it is when the decisions cannot be read', async () => {
    getMySpots.mockResolvedValue([spot()]);
    getCases.mockRejectedValue(new Error('unavailable'));
    renderWithProviders(<MySpotsScreen />);

    expect(await screen.findByText('Synthetic street 1')).toBeOnTheScreen();
    await waitFor(() => expect(getCases).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.queryByTestId('late-rejection')).toBeNull();
    expect(screen.queryByText('Park yerleriniz yüklenemedi.')).toBeNull();
  });

  it('asks for the decisions only when a listing has ended', async () => {
    getMySpots.mockResolvedValue([
      spot({ status: 'PENDING_REVIEW', expiresAt: null }),
      spot({ id: OTHER_ID, addressText: 'Synthetic street 2', status: 'REJECTED', expiresAt: null }),
    ]);
    renderWithProviders(<MySpotsScreen />);

    expect(await screen.findByText('Synthetic street 2')).toBeOnTheScreen();
    await act(async () => {});
    expect(getCases).not.toHaveBeenCalled();
  });

  it.each([
    ['a misuse in the words for the person it is about', { reason: 'ABUSE_REPORT' }, 'Kurallara aykırı kullanım'],
    ['a stored MARK_RISKY as a rejection', { resolutionAction: 'MARK_RISKY' }, 'Sahte fotoğraf'],
  ])('reads %s', async (_case, change, reason) => {
    getMySpots.mockResolvedValue([spot()]);
    getCases.mockResolvedValue([{ ...decision, ...change }]);
    renderWithProviders(<MySpotsScreen />);

    expect(await screen.findByText(`${WITHOUT_REASON} Gerekçe: ${reason}.`)).toBeOnTheScreen();
  });

  it('shows the decision that stands when an appeal took an earlier one back', async () => {
    getMySpots.mockResolvedValue([spot()]);
    getCases.mockResolvedValue([
      { ...decision, id: '0b8f6c3a-0000-4000-8000-0000000000c0', reason: 'OLD_PHOTO', appealStatus: 'ACCEPTED' },
      decision,
    ]);
    renderWithProviders(<MySpotsScreen />);

    expect(await screen.findByText(WITH_REASON)).toBeOnTheScreen();
    expect(screen.getAllByTestId('late-rejection')).toHaveLength(1);
  });

  it('gives the link the touch size of the app', async () => {
    getMySpots.mockResolvedValue([spot()]);
    renderWithProviders(<MySpotsScreen />);

    const link = await screen.findByRole('link', { name: 'Bu karara itiraz et' });
    expect(StyleSheet.flatten(link.props.style).minHeight).toBeGreaterThanOrEqual(44);
  });

  it('reads the decisions again when the tab is shown again', async () => {
    getMySpots.mockResolvedValue([spot()]);
    getCases.mockResolvedValueOnce([]);
    renderWithProviders(<MySpotsScreen />);
    expect(await screen.findByText('Synthetic street 1')).toBeOnTheScreen();
    act(() => {
      mockFocus.effect?.();
    });
    await waitFor(() => expect(getCases).toHaveBeenCalledTimes(1));

    act(() => {
      mockFocus.effect?.();
    });

    expect(await screen.findByText(WITH_REASON)).toBeOnTheScreen();
    expect(getCases).toHaveBeenCalledTimes(2);
  });

  it('reads the decisions again when the list is pulled', async () => {
    getMySpots.mockResolvedValue([spot()]);
    getCases.mockResolvedValueOnce([]);
    renderWithProviders(<MySpotsScreen />);
    expect(await screen.findByText('Synthetic street 1')).toBeOnTheScreen();
    await waitFor(() => expect(getCases).toHaveBeenCalledTimes(1));

    await act(async () => {
      screen.UNSAFE_getByType(FlatList).props.onRefresh();
    });

    expect(await screen.findByText(WITH_REASON)).toBeOnTheScreen();
  });
});
