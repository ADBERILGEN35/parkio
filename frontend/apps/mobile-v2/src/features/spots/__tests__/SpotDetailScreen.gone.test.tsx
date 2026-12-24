import { act, fireEvent, screen } from '@testing-library/react-native';
import type { QueryClient } from '@tanstack/react-query';
import { ConflictError, NotFoundError, ServerError } from '@parkio/api-client';
import type { PublicSpot, Spot } from '@parkio/types';
import { PageInFront } from '@/components/ui/announce';
import { parkingKeys } from '@/data/keys';
import { mySpotsQueryOptions } from '@/data/query-options/parking';
import { tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { moderationApi, parkingApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos, liveRegionOf } from '@/test/screenReader';
import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

const mockSpotId = '0b8f6c3a-0000-4000-8000-000000000001';

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: mockSpotId }),
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));
jest.mock('@/services/api', () => ({
  parkingApi: {
    getSpot: jest.fn(),
    getMySpots: jest.fn(),
    getMySpot: jest.fn(),
    getActiveParkingSession: jest.fn(async () => null),
    verifySpot: jest.fn(),
    claimSpot: jest.fn(),
  },
  moderationApi: { createReport: jest.fn() },
}));
jest.mock('@/features/spots/useSpotPhoto', () => ({ useSpotPhoto: () => ({ data: null }) }));
jest.mock('@/features/spots/useSavedVehicleType', () => ({ useSavedVehicleType: () => null }));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/parking/ActiveParkingSessionBanner', () => ({ ActiveParkingSessionBanner: () => null }));

const getSpot = parkingApi.getSpot as jest.Mock;
const getMySpots = parkingApi.getMySpots as jest.Mock;
const verifySpot = parkingApi.verifySpot as jest.Mock;
const claimSpot = parkingApi.claimSpot as jest.Mock;
const createReport = moderationApi.createReport as jest.Mock;

const spot = (overrides: Partial<PublicSpot> = {}): PublicSpot =>
  ({
    id: mockSpotId,
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: 'Örnek sokak',
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    viewerOwnsSpot: false,
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 40 * 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    ...overrides,
  }) as PublicSpot;

const refused = (code: string) => ({ code, message: 'x', traceId: 't', timestamp: '2026-12-24T09:00:00Z' });
const gone = () => new NotFoundError(refused('SPOT_NOT_FOUND'));
const GONE = tr['spot.notFound'];
const FAILED = tr['spot.loadError'];

/** An answer is there after the first timer, and reaches the page with a timer that it starts then. */
const answered = () =>
  act(async () => {
    for (let timer = 0; timer < 4; timer += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });

const page = (inFront = true) => (
  <ToastProvider>
    <PageInFront.Provider value={inFront}>
      <SpotDetailScreen />
    </PageInFront.Provider>
  </ToastProvider>
);
async function open() {
  const { queryClient } = renderWithProviders(page());
  await answered();
  return queryClient;
}

/** As the timer of the page does, and coming back to the app. */
async function askAgain(client: QueryClient) {
  await act(() => client.refetchQueries({ queryKey: parkingKeys.spot(mockSpotId), exact: true }));
  await answered();
}

/** The title of the page; the toast with the same words is a button. */
const goneTitle = () => screen.queryByRole('header', { name: GONE });

async function verify() {
  fireEvent.press(screen.getByRole('button', { name: tr['spot.verify'] }));
  fireEvent.press(screen.getByRole('button', { name: tr['spot.verifyResult.FILLED'] }));
  await answered();
}
async function claim() {
  fireEvent.press(screen.getByRole('button', { name: tr['spot.claim'] }));
  fireEvent.press(screen.getAllByText(tr['spot.claim.confirmCta']).at(-1)!);
  await answered();
}
function writeReport() {
  fireEvent.press(screen.getByLabelText(tr['spot.report']));
  fireEvent.press(screen.getByText(tr['report.ABUSE_REPORT']));
}
async function report() {
  writeReport();
  fireEvent.press(screen.getAllByText(tr['spot.report.submit']).at(-1)!);
  await answered();
}

describe('the page of a spot that is gone', () => {
  let said: () => string[];
  beforeEach(() => {
    jest.clearAllMocks();
    getSpot.mockReset().mockResolvedValue(spot());
    getMySpots.mockReset().mockResolvedValue([]);
    said = listenOnIos();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('says so once when it goes while it is open', async () => {
    const client = await open();
    expect(said()).toEqual([]);

    getSpot.mockImplementation(async () => Promise.reject(gone()));
    await askAgain(client);
    expect(said()).toEqual([GONE]);
    expect(liveRegionOf(goneTitle()!)).not.toBeNull();

    await askAgain(client);
    expect(getSpot).toHaveBeenCalledTimes(3);
    expect(said()).toEqual([GONE]);
  });

  it('stays gone when a later request fails in another way, until an answer comes', async () => {
    const client = await open();
    getSpot.mockImplementation(async () => Promise.reject(gone()));
    await askAgain(client);

    getSpot.mockImplementation(async () => Promise.reject(new ServerError(503, refused('SERVICE_UNAVAILABLE'))));
    await askAgain(client);
    expect(goneTitle()).toBeOnTheScreen();
    expect(said()).toEqual([GONE]);

    getSpot.mockResolvedValue(spot());
    await askAgain(client);
    expect(goneTitle()).toBeNull();
    expect(screen.getAllByText('Örnek sokak')[0]).toBeOnTheScreen();
  });

  it.each([
    ['verification', verifySpot, verify],
    ['claim', claimSpot, claim],
    ['report', createReport, report],
  ])('does not repeat the answer to a refused %s', async (_what, request, press) => {
    await open();
    request.mockRejectedValue(gone());
    getSpot.mockImplementation(async () => Promise.reject(gone()));
    await press();

    expect(request).toHaveBeenCalledTimes(1);
    expect(goneTitle()).toBeOnTheScreen();
    expect(liveRegionOf(goneTitle()!)).toBeNull();
    expect(said()).toEqual([GONE]);
  });

  it('is still said after an answer in other words', async () => {
    await open();
    verifySpot.mockRejectedValue(new ConflictError(refused('SPOT_NOT_ACTIVE')));
    let refuse: (error: unknown) => void = () => undefined;
    getSpot.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
    await verify();
    expect(said()).toEqual([tr['common.error.generic']]);

    await act(async () => refuse(gone()));
    await answered();
    expect(said()).toEqual([tr['common.error.generic'], GONE]);
  });

  it('is said when it goes later than the refusal', async () => {
    const client = await open();
    verifySpot.mockRejectedValue(gone());
    await verify();
    expect(said()).toEqual([GONE]);
    expect(goneTitle()).toBeNull();

    getSpot.mockImplementation(async () => Promise.reject(gone()));
    await askAgain(client);
    expect(goneTitle()).toBeOnTheScreen();
    expect(said()).toEqual([GONE, GONE]);
  });

  it('waits with it while another page covers this one', async () => {
    const { queryClient, rerender } = renderWithProviders(page());
    await answered();
    rerender(page(false));
    getSpot.mockImplementation(async () => Promise.reject(gone()));
    await askAgain(queryClient);
    expect(goneTitle()).toBeOnTheScreen();
    expect(said()).toEqual([]);

    rerender(page());
    expect(said()).toEqual([GONE]);
  });

  it('waits with it while a report covers the page', async () => {
    const client = await open();
    writeReport();
    getSpot.mockImplementation(async () => Promise.reject(gone()));
    await askAgain(client);
    expect(said()).toEqual([]);

    fireEvent.press(screen.getAllByTestId('sheet-backdrop').at(-1)!);
    expect(said()).toEqual([GONE]);
  });

  it('says nothing of the kind while it may be a spot of one’s own that waits for its review', async () => {
    let answer: (spots: Spot[]) => void = () => undefined;
    getMySpots.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    getSpot.mockImplementation(async () => Promise.reject(gone()));
    const client = await open();
    expect(goneTitle()).toBeNull();

    await act(async () => answer([spot({ status: 'PENDING_REVIEW' }) as Spot]));
    await answered();
    expect(screen.getAllByText('Örnek sokak')[0]).toBeOnTheScreen();
    expect(said()).toEqual([]);

    // Published now: the public answer comes to a page that has shown the spot all the time.
    getSpot.mockResolvedValue(spot({ viewerOwnsSpot: true }));
    await askAgain(client);
    expect(said()).toEqual([]);
  });

  it('waits also while a list from before the spot is read again', async () => {
    let answer: (spots: Spot[]) => void = () => undefined;
    getMySpots.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    getSpot.mockImplementation(async () => Promise.reject(gone()));
    const { queryClient, rerender } = renderWithProviders(<></>);
    const older = [spot({ id: '0b8f6c3a-0000-4000-8000-000000000002' }) as Spot];
    queryClient.setQueryData(mySpotsQueryOptions().queryKey, older, { updatedAt: Date.now() - 60_000 });
    rerender(page());
    await answered();
    expect(goneTitle()).toBeNull();

    await act(async () => answer([spot({ status: 'PENDING_REVIEW' }) as Spot, ...older]));
    await answered();
    expect(screen.getAllByText('Örnek sokak')[0]).toBeOnTheScreen();
    expect(said()).toEqual([]);
  });

  it('waits only a moment for whose it is, and gives way to one’s own spot when that comes later', async () => {
    jest.useFakeTimers();
    const pass = (ms: number) =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });
    let answer: (spots: Spot[]) => void = () => undefined;
    getMySpots.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    getSpot.mockImplementation(async () => Promise.reject(gone()));
    renderWithProviders(page());
    await pass(2_900);
    expect(goneTitle()).toBeNull();
    await pass(200);
    expect(goneTitle()).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: tr['common.back'] })).toBeEnabled();
    expect(said()).toEqual([GONE]);

    answer([spot({ status: 'PENDING_REVIEW' }) as Spot]);
    await pass(100);
    expect(goneTitle()).toBeNull();
    expect(screen.getAllByText('Örnek sokak')[0]).toBeOnTheScreen();
    expect(said()).toEqual([GONE, tr['common.loaded']]);
  });

  it('stays, said once, while whose it is does not load and is asked again', async () => {
    const down = () => new ServerError(503, refused('SERVICE_UNAVAILABLE'));
    getMySpots.mockImplementation(async () => Promise.reject(down()));
    getSpot.mockImplementation(async () => Promise.reject(gone()));
    const client = await open();
    expect(goneTitle()).toBeOnTheScreen();

    let refuse: (error: unknown) => void = () => undefined;
    getMySpots.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
    act(() => void client.refetchQueries().catch(() => undefined));
    await answered();
    expect(getMySpots).toHaveBeenCalledTimes(2);
    expect(goneTitle()).toBeOnTheScreen();
    await act(async () => refuse(down()));
    await answered();
    expect(said()).toEqual([GONE]);
  });
});

describe('the page of a spot that does not load', () => {
  let said: () => string[];
  const failed = () => new ServerError(503, refused('SERVICE_UNAVAILABLE'));
  beforeEach(() => {
    jest.clearAllMocks();
    getSpot.mockReset().mockImplementation(async () => Promise.reject(failed()));
    getMySpots.mockReset().mockResolvedValue([]);
    said = listenOnIos();
  });
  afterEach(() => jest.restoreAllMocks());

  it('says so once, keeps it while the app asks again by itself, and says that it has come', async () => {
    const client = await open();
    expect(screen.getByRole('header', { name: FAILED })).toBeOnTheScreen();
    expect(said()).toEqual([FAILED]);
    expect(liveRegionOf(screen.getByRole('header', { name: FAILED }))).not.toBeNull();

    let answer: (value: unknown) => void = () => undefined;
    getSpot.mockReturnValue(new Promise((_resolve, reject) => (answer = reject)));
    act(() => void client.refetchQueries({ queryKey: parkingKeys.spot(mockSpotId), exact: true }).catch(() => undefined));
    await answered();
    expect(screen.getByRole('header', { name: FAILED })).toBeOnTheScreen();
    await act(async () => answer(failed()));
    await answered();
    expect(said()).toEqual([FAILED]);

    getSpot.mockResolvedValue(spot());
    await askAgain(client);
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(said()).toEqual([FAILED, tr['common.loaded']]);
  });

  it('says it again after "Tekrar dene", and does not wait for whose it is', async () => {
    getMySpots.mockReturnValue(new Promise(() => undefined));
    await open();
    let answer: (value: unknown) => void = () => undefined;
    getSpot.mockReturnValue(new Promise((_resolve, reject) => (answer = reject)));
    fireEvent.press(screen.getByRole('button', { name: tr['map.state.retry'] }));
    await answered();
    expect(screen.queryByText(FAILED)).toBeNull();

    await act(async () => answer(failed()));
    await answered();
    expect(said()).toEqual([FAILED, FAILED]);
  });
});
