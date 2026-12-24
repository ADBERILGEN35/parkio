import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { ConflictError } from '@parkio/api-client';
import type { ParkingStatus, Spot } from '@parkio/types';
import { ToastProvider } from '@/providers/ToastProvider';
import { writeJson } from '@/services/jsonStore';
import { parkingApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import MySpotsScreen from '../../../../app/(main)/(tabs)/my-spots';
import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

const mockSpotId = '0b8f6c3a-0000-4000-8000-000000000001';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: mockSpotId }),
  useFocusEffect: jest.fn(),
}));
jest.mock('@/services/api', () => ({
  parkingApi: { getMySpots: jest.fn(), getSpot: jest.fn(), withdrawSpot: jest.fn() },
  moderationApi: { getCasesAboutMe: jest.fn(async () => []) },
}));
jest.mock('@/features/spots/useSpotPhoto', () => ({ useSpotPhoto: () => ({ data: null }) }));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/spots/SpotActions', () => ({ SpotActions: () => null }));

const getMySpots = parkingApi.getMySpots as jest.Mock;
const getSpot = parkingApi.getSpot as jest.Mock;
const withdrawSpot = parkingApi.withdrawSpot as jest.Mock;

function ownSpot(overrides: Partial<Spot> = {}): Spot {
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
    status: 'ACTIVE',
    viewerOwnsSpot: true,
    endReason: null,
    expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    ownerUserId: 'owner-1',
    confidenceScore: 0.5,
    verificationCount: 0,
    filledReportCount: 0,
    ...overrides,
  };
}

function serve(spot: Spot) {
  getMySpots.mockResolvedValue([spot]);
  getSpot.mockResolvedValue(spot);
}

const SCREENS = [
  ['My Spots', MySpotsScreen],
  ['the spot page', SpotDetailScreen],
] as const;
const WITHDRAW = /^Paylaşımı geri çek/;
const QUESTION = 'Paylaşım geri çekilsin mi?';

/** PG-2: a wrong pin or a photo of a person stayed on the map until the time of the spot ran out. */
describe.each(SCREENS)('withdrawing an own spot in %s', (_name, Screen) => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await writeJson('locale', 'tr');
  });

  const show = () => renderWithProviders(<ToastProvider><Screen /></ToastProvider>);

  it('asks first, says what follows, and shows the spot as withdrawn', async () => {
    serve(ownSpot());
    withdrawSpot.mockImplementation(async () => {
      const withdrawn = ownSpot({ status: 'EXPIRED', endReason: 'WITHDRAWN_BY_OWNER' });
      serve(withdrawn);
      return withdrawn;
    });
    show();

    fireEvent.press(await screen.findByRole('button', { name: WITHDRAW }));
    const window = within(screen.getByTestId('confirm-card'));
    expect(window.getByText(QUESTION)).toBeTruthy();
    expect(window.getByText(/Park yeri haritadan kalkar/)).toHaveTextContent(
      /puanlar sizde kalır.*yeni bir fotoğraf gerekir/,
    );
    expect(withdrawSpot).not.toHaveBeenCalled();

    fireEvent.press(window.getByRole('button', { name: 'Geri çek' }));
    expect((await screen.findAllByText('Geri çekildi')).length).toBeGreaterThan(0);
    expect(withdrawSpot.mock.calls).toEqual([[mockSpotId]]);
    expect(screen.getByText('Paylaşımınız geri çekildi.')).toBeTruthy();
    expect(screen.queryByText(QUESTION)).toBeNull();
    expect(screen.queryByRole('button', { name: WITHDRAW })).toBeNull();
    // Taken back is not run out, and the time left on its clock no longer counts.
    expect(screen.queryByText('Süresi doldu')).toBeNull();
    expect(screen.queryByText('Bu paylaşımın süresi doldu.')).toBeNull();
  });

  it('sends nothing when the driver keeps the spot', async () => {
    serve(ownSpot());
    show();
    fireEvent.press(await screen.findByRole('button', { name: WITHDRAW }));
    fireEvent.press(screen.getByRole('button', { name: 'Vazgeç' }));
    await waitFor(() => expect(screen.queryByText(QUESTION)).not.toBeOnTheScreen());
    expect(withdrawSpot).not.toHaveBeenCalled();
  });

  it.each<ParkingStatus>(['PENDING_VALIDATION', 'PENDING_REVIEW'])(
    'offers it while the spot waits for its check (%s)',
    async (status) => {
      serve(ownSpot({ status, expiresAt: null }));
      show();
      fireEvent.press(await screen.findByRole('button', { name: WITHDRAW }));
      // The points of a share come when it goes live: there are none to keep, and there will be none.
      expect(screen.getByText(/^Park yeri haritada yayınlanmaz/)).toHaveTextContent(
        /puan verilmez.*yeni bir fotoğraf gerekir/,
      );
      expect(screen.queryByText(/haritadan kalkar|sizde kalır/)).toBeNull();
    },
  );

  // Reports have taken it off the map: it cannot be "removed from the map" once more.
  it('says of a spot that is not on the map that withdrawing ends it for good', async () => {
    serve(ownSpot({ status: 'SUSPICIOUS', communityWarning: null }));
    show();
    fireEvent.press(await screen.findByRole('button', { name: WITHDRAW }));
    const window = within(screen.getByTestId('confirm-card'));
    expect(window.getByText(/^Park yeri şu anda haritada gösterilmiyor;/)).toHaveTextContent(
      /geri çektiğinizde paylaşım tamamen sona erer.*puanlar sizde kalır.*yeni bir fotoğraf gerekir/,
    );
    expect(window.queryByText(/haritadan kalkar/)).toBeNull();
  });

  it.each<[string, Partial<Spot>]>([
    ['with a warning', { communityWarning: 'POSSIBLY_FILLED' }],
    ['from a server that says nothing of warnings', {}],
  ])('says of a doubted spot %s that it leaves the map', async (_name, change) => {
    serve(ownSpot({ status: 'SUSPICIOUS', ...change }));
    show();
    fireEvent.press(await screen.findByRole('button', { name: WITHDRAW }));
    expect(screen.getByText(/^Park yeri haritadan kalkar/)).toBeOnTheScreen();
    expect(screen.queryByText(/haritada gösterilmiyor/)).toBeNull();
  });

  it.each<ParkingStatus>(['VERIFIED', 'SUSPICIOUS'])('offers it for a listed spot (%s)', async (status) => {
    serve(ownSpot({ status }));
    show();
    expect(await screen.findByRole('button', { name: WITHDRAW })).toBeTruthy();
  });

  it.each<[string, Partial<Spot>]>([
    ['a taken spot', { status: 'FILLED' }],
    ['a spot whose time ran out', { status: 'EXPIRED' }],
    ['a spot whose time ran out since the answer', { expiresAt: new Date(Date.now() - 1000).toISOString() }],
    ['a refused spot', { status: 'REJECTED' }],
    ['a spot nobody could check', { status: 'REVIEW_FAILED' }],
    ['a server that cannot do it yet', { endReason: undefined }],
  ])('does not offer it for %s', async (_reason, change) => {
    serve(ownSpot(change));
    show();
    expect((await screen.findAllByText('Synthetic street 1')).length).toBeGreaterThan(0);
    await waitFor(() => expect(getMySpots).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: WITHDRAW })).toBeNull();
  });

  it('says why it is too late, and reads the spot again', async () => {
    serve(ownSpot());
    withdrawSpot.mockImplementation(async () => {
      serve(ownSpot({ status: 'FILLED' }));
      throw new ConflictError({
        code: 'SPOT_NOT_WITHDRAWABLE',
        message: 'Server text that nobody reads',
        traceId: 'trace-test',
        timestamp: '2026-12-24T10:00:00Z',
      });
    });
    show();
    fireEvent.press(await screen.findByRole('button', { name: WITHDRAW }));
    fireEvent.press(screen.getByRole('button', { name: 'Geri çek' }));

    expect(await screen.findByText('Bu paylaşım artık geri çekilemez.')).toBeTruthy();
    expect((await screen.findAllByText('Dolu')).length).toBeGreaterThan(0);
    expect(screen.queryByText(QUESTION)).toBeNull();
    expect(screen.queryByRole('button', { name: WITHDRAW })).toBeNull();
  });

  it('reads in English', async () => {
    await writeJson('locale', 'en');
    serve(ownSpot());
    show();
    fireEvent.press(await screen.findByRole('button', { name: /^Withdraw listing/ }));
    expect(screen.getByText('Withdraw this listing?')).toBeTruthy();
    expect(screen.getByText(/^The spot leaves the map/)).toHaveTextContent(/You keep the points/);
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeTruthy();
  });

  it('says in English of a spot that is not on the map that this ends it', async () => {
    await writeJson('locale', 'en');
    serve(ownSpot({ status: 'SUSPICIOUS', communityWarning: null }));
    show();
    fireEvent.press(await screen.findByRole('button', { name: /^Withdraw listing/ }));
    expect(screen.getByText(/^The spot is not on the map now;/)).toHaveTextContent(
      /withdrawing ends the listing for good.*You keep the points/,
    );
    expect(screen.queryByText(/^The spot leaves the map/)).toBeNull();
  });

  it('says in English that a waiting share earns nothing', async () => {
    await writeJson('locale', 'en');
    serve(ownSpot({ status: 'PENDING_REVIEW', expiresAt: null }));
    show();
    fireEvent.press(await screen.findByRole('button', { name: /^Withdraw listing/ }));
    expect(screen.getByText(/^The spot will not go live/)).toHaveTextContent(/earns no points/);
    expect(screen.queryByText(/You keep the points/)).toBeNull();
  });

  it('keeps the whole label in sight at a large text size', async () => {
    serve(ownSpot());
    show();
    const button = await screen.findByRole('button', { name: WITHDRAW });
    expect(within(button).getByText('Paylaşımı geri çek').props.numberOfLines).toBeUndefined();
  });
});

// The server sends `endReason: null` with every spot, so only the owner check keeps the button away.
it("does not offer it on the page of somebody else's spot", async () => {
  jest.clearAllMocks();
  await writeJson('locale', 'tr');
  getMySpots.mockResolvedValue([]);
  getSpot.mockResolvedValue(ownSpot({ viewerOwnsSpot: false }));
  renderWithProviders(<ToastProvider><SpotDetailScreen /></ToastProvider>);
  expect((await screen.findAllByText('Synthetic street 1')).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: WITHDRAW })).toBeNull();
});

it('names the place in the list, where every spot has its own button', async () => {
  await writeJson('locale', 'tr');
  serve(ownSpot());
  renderWithProviders(<MySpotsScreen />);
  expect(
    await screen.findByRole('button', { name: 'Paylaşımı geri çek, Synthetic street 1' }),
  ).toBeTruthy();
});
