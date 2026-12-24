import type { ComponentType } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { NetworkError, NotFoundError, ServerError } from '@parkio/api-client';
import type { CaseAboutMe, ModerationCase, MunicipalFacility, PublicSpot } from '@parkio/types';
import { moderationKeys, parkingKeys } from '@/data/keys';
import { forgetVerificationResends, recordVerificationResend } from '@/features/auth/verificationResend';
import { tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { authApi, moderationApi, parkingApi, placesApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
import CheckEmailScreen from '../../../../app/(auth)/check-email';
import ResetPasswordScreen from '../../../../app/(auth)/reset-password';
import VerifyEmailScreen from '../../../../app/(auth)/verify-email';
import FacilityScreen from '../../../../app/(main)/facilities/[id]';
import ModerationCaseScreen from '../../../../app/(main)/moderation/[id]';
import ReportsScreen from '../../../../app/(main)/reports';
import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

type Address = Record<string, string>;
const mockAddress: { current: Address } = { current: {} };

jest.mock('expo-router', () => ({
  Redirect: () => null,
  useFocusEffect: () => undefined,
  useLocalSearchParams: () => mockAddress.current,
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));
jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: true, smartParkingAssistant: true, publicExplore: true },
  },
}));
jest.mock('@/services/api', () => ({
  authApi: { resetPassword: jest.fn(), verifyEmail: jest.fn(), resendVerification: jest.fn() },
  moderationApi: {
    createReport: jest.fn(),
    getModerationCase: jest.fn(),
    getCaseReports: jest.fn(async () => []),
    resolveModerationCase: jest.fn(),
    getMyReports: jest.fn(async () => []),
    getCasesAboutMe: jest.fn(),
  },
  parkingApi: {
    getSpot: jest.fn(),
    getMySpots: jest.fn(),
    getMySpot: jest.fn(),
    getSpotMediaAccessUrl: jest.fn(async () => ({ accessUrl: 'https://media.parkio.test/p.jpg' })),
    getActiveParkingSession: jest.fn(async () => null),
    claimSpot: jest.fn(),
    getMunicipalFacility: jest.fn(),
  },
  placesApi: { favouriteParkingStatus: jest.fn(), addFavouriteParking: jest.fn() },
}));
jest.mock('@/features/spots/useSavedVehicleType', () => ({ useSavedVehicleType: () => null }));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/parking/ActiveParkingSessionBanner', () => ({ ActiveParkingSessionBanner: () => null }));

const mocked = (method: unknown) => method as jest.Mock;
const refused = (code: string) => ({ code, message: 'x', traceId: 't', timestamp: '2026-12-24T09:00:00Z' });
const gone = () => new NotFoundError(refused('SPOT_NOT_FOUND'));
const down = () => new ServerError(503, refused('SERVICE_UNAVAILABLE'));

const spot = (id: string, overrides: Partial<PublicSpot> = {}): PublicSpot =>
  ({
    id,
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: `Sokak ${id}`,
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

const moderationCase = (id: string): ModerationCase => ({
  id,
  targetType: 'PARKING_SPOT',
  targetId: `spot-of-${id}`,
  reason: 'FAKE_PHOTO',
  severity: 'MEDIUM',
  status: 'OPEN',
  assignedModeratorId: null,
  reportCount: 1,
  resolutionAction: null,
  resolutionNote: null,
  openedAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
  resolvedAt: null,
});

const carPark = (id: string) =>
  ({
    id,
    displayName: `Otopark ${id}`,
    operatorName: null,
    facilityType: 'OFF_STREET',
    addressText: 'Konak, İzmir',
    latitude: 38.4237,
    longitude: 27.1428,
    capacityTotal: 59,
    availableSpaces: 12,
    occupiedSpaces: 47,
    freshness: 'LIVE',
    attribution: 'OpenStreetMap contributors',
    sourceLabel: 'IZUM',
    lastUpdatedAt: new Date().toISOString(),
    contributingSourceKeys: ['izmir-izum-otoparklar'],
    selectedFieldProvenanceSummary: null,
    registryConfidenceOrReviewStatus: null,
    availabilitySource: 'izmir-izum-otoparklar',
    availabilityFreshness: 'LIVE',
    availabilityObservationTimestamp: new Date().toISOString(),
  }) as MunicipalFacility;

const decision = (id: string): CaseAboutMe => ({
  id,
  reason: 'ABUSE_REPORT',
  resolutionAction: 'REDUCE_TRUST',
  resolvedAt: '2026-06-12T11:00:00Z',
  appealable: false,
  appealStatus: 'OPEN',
});

/** An answer reaches the page with a timer; a case asks for its spot only then, and that for its photo. */
async function answered() {
  for (let answer = 0; answer < 3; answer += 1) {
    await act(async () => {
      for (let timer = 0; timer < 4; timer += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}
const pass = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

/** Opens a page; `link` does what the router does with a link that arrives while the page is open. */
function show(Page: ComponentType, address: Address) {
  const page = () => (
    <ToastProvider>
      <Page />
    </ToastProvider>
  );
  mockAddress.current = address;
  const { queryClient, rerender } = renderWithProviders(page());
  const link = (next: Address) => {
    mockAddress.current = next;
    rerender(page());
  };
  return { queryClient, link };
}
async function open(Page: ComponentType, address: Address) {
  const { queryClient, link } = show(Page, address);
  await answered();
  return {
    queryClient,
    link: async (next: Address) => {
      link(next);
      await answered();
    },
  };
}

/** An answer that comes when the test says so. */
function later() {
  let answer: (value?: unknown) => void = () => undefined;
  let refuse: (error: unknown) => void = () => undefined;
  const promise = new Promise((resolve, reject) => {
    answer = resolve;
    refuse = reject;
  });
  return {
    promise,
    answer: async (value: unknown) => {
      await act(async () => answer(value));
      await answered();
    },
    refuse: async (error: unknown) => {
      await act(async () => refuse(error));
      await answered();
    },
  };
}

const heading = (name: string) => screen.queryByRole('header', { name });

beforeEach(() => {
  jest.clearAllMocks();
  useAuthStore.setState({
    status: 'authenticated',
    user: { id: 'u1', email: 'mod@parkio.test', roles: ['MODERATOR'], status: 'ACTIVE', emailVerified: true } as never,
  });
  mocked(parkingApi.getSpot).mockReset().mockImplementation(async (id: string) => spot(id));
  mocked(parkingApi.getMySpots).mockReset().mockResolvedValue([]);
  mocked(parkingApi.getMunicipalFacility).mockReset().mockImplementation(async (id: string) => carPark(id));
  mocked(placesApi.favouriteParkingStatus).mockReset().mockResolvedValue({ favouritedTargetIds: [] });
  mocked(moderationApi.getModerationCase)
    .mockReset()
    .mockImplementation(async (id: string) => moderationCase(id));
  mocked(moderationApi.getCasesAboutMe).mockReset().mockResolvedValue([decision('case-a')]);
  mocked(moderationApi.createReport).mockReset().mockResolvedValue({});
  mocked(moderationApi.resolveModerationCase).mockReset().mockResolvedValue({});
  mocked(authApi.resetPassword).mockReset().mockResolvedValue(undefined);
  mocked(authApi.verifyEmail).mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  onlineManager.setOnline(true);
  forgetVerificationResends();
  act(() => useAuthStore.setState({ status: 'anonymous', user: null }));
});

describe('a link to another spot', () => {
  const noteField = () => screen.getByLabelText(tr['spot.report.descriptionLabel']);
  function writeReport(note: string) {
    fireEvent.press(screen.getByLabelText(tr['spot.report']));
    fireEvent.press(screen.getByText(tr['report.ABUSE_REPORT']));
    expect(noteField().props.value).toBe('');
    fireEvent.changeText(noteField(), note);
  }
  async function send() {
    fireEvent.press(screen.getAllByText(tr['spot.report.submit']).at(-1)!);
    await answered();
  }
  const reported = () =>
    mocked(moderationApi.createReport).mock.calls.map(([body]) => [body.targetId, body.description]);

  it('closes the report that was open: one goes to the other spot only when it is begun there', async () => {
    const { link } = await open(SpotDetailScreen, { id: 'a' });
    writeReport('Yol kapalıydı');
    await link({ id: 'b' });
    expect(heading('Sokak b')).toBeOnTheScreen();
    expect(screen.queryByLabelText(tr['spot.report.descriptionLabel'])).toBeNull();
    expect(reported()).toEqual([]);

    writeReport('Tabela var');
    await send();
    expect(reported()).toEqual([['b', 'Tabela var']]);
  });

  it('leaves a half-written report alone when it is the same link again', async () => {
    const { link } = await open(SpotDetailScreen, { id: 'a' });
    writeReport('Yol kapalıydı');
    await link({ id: 'a' });
    expect(noteField().props.value).toBe('Yol kapalıydı');
  });

  it('keeps the report that is written there when the answer to the first one comes', async () => {
    const first = later();
    mocked(moderationApi.createReport).mockReturnValueOnce(first.promise);
    const { link } = await open(SpotDetailScreen, { id: 'a' });
    writeReport('Yol kapalıydı');
    await send();
    fireEvent.press(screen.getByTestId('sheet-backdrop'));
    await link({ id: 'b' });
    writeReport('Tabela var');
    await first.answer({});
    expect(noteField().props.value).toBe('Tabela var');
    await send();
    expect(reported()).toEqual([
      ['a', 'Yol kapalıydı'],
      ['b', 'Tabela var'],
    ]);
  });

  it('shows it, although the person has parked at the first one', async () => {
    mocked(parkingApi.claimSpot).mockResolvedValue(undefined);
    const { link } = await open(SpotDetailScreen, { id: 'a' });
    fireEvent.press(screen.getByRole('button', { name: tr['spot.claim'] }));
    fireEvent.press(screen.getAllByText(tr['spot.claim.confirmCta']).at(-1)!);
    await answered();
    expect(heading(tr['spot.claimed.title'])).toBeOnTheScreen();

    await link({ id: 'b' });
    expect(heading('Sokak b')).toBeOnTheScreen();
  });

  it('waits again for whose it is before it says "gone"', async () => {
    jest.useFakeTimers();
    mocked(parkingApi.getSpot).mockImplementation(async () => Promise.reject(gone()));
    mocked(parkingApi.getMySpots).mockReturnValue(new Promise(() => undefined));
    const { link } = show(SpotDetailScreen, { id: 'a' });
    await pass(3_100);
    expect(heading(tr['spot.notFound'])).toBeOnTheScreen();
    link({ id: 'b' });
    await pass(2_000);
    expect(heading(tr['spot.notFound'])).toBeNull();
    await pass(1_100);
    expect(heading(tr['spot.notFound'])).toBeOnTheScreen();
  });
});

describe('a link to another case', () => {
  const approve = () => screen.getByLabelText(tr['mod.action.APPROVE']);
  const confirm = () => screen.queryByLabelText(tr['common.ok']);
  function decide() {
    fireEvent.press(screen.getByLabelText(tr['mod.case.resolution']));
    fireEvent.press(approve());
  }
  // The dialog opens with the press there; an iPhone waits for the sheet to go.
  beforeEach(() => void jest.replaceProperty(Platform, 'OS', 'android'));

  it('takes no note and no decision along', async () => {
    const { link } = await open(ModerationCaseScreen, { id: 'case-a' });
    fireEvent.changeText(screen.getByLabelText(tr['mod.case.noteLabel']), 'Fotoğraf eski');
    decide();
    expect(confirm()).toBeOnTheScreen();
    await link({ id: 'case-b' });
    expect(confirm()).toBeNull();
    expect(screen.getByLabelText(tr['mod.case.noteLabel']).props.value).toBe('');
    expect(moderationApi.resolveModerationCase).not.toHaveBeenCalled();

    decide();
    fireEvent.press(confirm()!);
    await answered();
    expect(mocked(moderationApi.resolveModerationCase).mock.calls).toEqual([['case-b', { action: 'APPROVE' }]]);
  });

  it('does not count its photo as seen', async () => {
    mocked(parkingApi.getSpot).mockImplementation(async (id: string) => spot(id, { status: 'PENDING_REVIEW' }));
    const seen = () => fireEvent(screen.getByTestId('case-evidence-photo'), 'load');
    const { link } = await open(ModerationCaseScreen, { id: 'case-a' });
    seen();
    await link({ id: 'case-b' });
    fireEvent.press(screen.getByLabelText(tr['mod.case.resolution']));
    expect(approve()).toBeDisabled();
    seen();
    expect(approve()).toBeEnabled();
  });

  it('gets no decision that was made without a connection: it is tried at once, for the first one', async () => {
    mocked(moderationApi.resolveModerationCase).mockRejectedValue(new NetworkError());
    const { link } = await open(ModerationCaseScreen, { id: 'case-a' });
    fireEvent.changeText(screen.getByLabelText(tr['mod.case.noteLabel']), 'Fotoğraf eski');
    act(() => onlineManager.setOnline(false));
    decide();
    fireEvent.press(confirm()!);
    const tried = [['case-a', { action: 'APPROVE', note: 'Fotoğraf eski' }]];
    await answered();
    expect(mocked(moderationApi.resolveModerationCase).mock.calls).toEqual(tried);
    await link({ id: 'case-b' });
    act(() => onlineManager.setOnline(true));
    await answered();
    expect(mocked(moderationApi.resolveModerationCase).mock.calls).toEqual(tried);
  });

  it('does not show the answer for the first one as the other', async () => {
    const first = later();
    mocked(moderationApi.resolveModerationCase).mockReturnValue(first.promise);
    const { link, queryClient } = await open(ModerationCaseScreen, { id: 'case-a' });
    decide();
    fireEvent.press(confirm()!);
    await answered();
    await link({ id: 'case-b' });
    await first.answer({ ...moderationCase('case-a'), status: 'RESOLVED', resolutionAction: 'APPROVE' });
    expect(queryClient.getQueryData(moderationKeys.caseDetail('case-b'))).toMatchObject({ id: 'case-b' });
    expect(screen.getByLabelText(tr['mod.case.resolution'])).toBeOnTheScreen();
  });
});

describe('a link to another car park', () => {
  /** The list of the map has read it a moment ago. */
  const listed = (client: QueryClient, id: string) =>
    client.setQueryData(parkingKeys.municipalNearby({ lat: 38.42, lng: 27.14, radiusMeters: 1_000 }), {
      facilities: [carPark(id)],
      roadsidePublished: true,
    });

  it('shows nothing of the first one under the name of the other', async () => {
    mocked(placesApi.addFavouriteParking).mockRejectedValue(down());
    const { link, queryClient } = await open(FacilityScreen, { id: 'a' });
    fireEvent.press(screen.getByTestId('favourite-parking-toggle'));
    await answered();
    expect(screen.getByText(tr['favouriteParking.failed'])).toBeOnTheScreen();

    listed(queryClient, 'b');
    await link({ id: 'b' });
    expect(heading('Otopark b')).toBeOnTheScreen();
    expect(screen.queryByText(tr['favouriteParking.failed'])).toBeNull();
  });

  it('asks for its own record, although the list has just read it', async () => {
    const { link, queryClient } = await open(FacilityScreen, { id: 'a' });
    listed(queryClient, 'b');
    await link({ id: 'b' });
    expect(mocked(parkingApi.getMunicipalFacility).mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
  });
});

describe('a link from outside', () => {
  const password = () => screen.getByLabelText(tr['auth.reset.newPassword']);
  async function setPassword() {
    fireEvent.changeText(password(), 'Testtest-testtest-1A');
    fireEvent.changeText(screen.getByLabelText(tr['auth.reset.confirmPassword']), 'Testtest-testtest-1A');
    fireEvent.press(screen.getByRole('button', { name: tr['auth.reset.cta'] }));
    await answered();
  }

  it('to a decision shows the decisions, not the reports that were open', async () => {
    const { link } = await open(ReportsScreen, {});
    expect(screen.getByLabelText(tr['reports.tab.sent'])).toBeSelected();
    await link({ caseId: 'case-a' });
    expect(screen.getByLabelText(tr['reports.tab.penalties'])).toBeSelected();
  });

  it('for a new password asks for one, although the link before was used', async () => {
    useAuthStore.setState({ status: 'anonymous', user: null });
    const { link } = await open(ResetPasswordScreen, { token: 'link-a' });
    await setPassword();
    expect(heading(tr['auth.reset.successTitle'])).toBeOnTheScreen();
    await link({ token: 'link-b' });
    expect(password().props.value).toBe('');
    await setPassword();
    expect(mocked(authApi.resetPassword).mock.calls.map(([body]) => body.token)).toEqual(['link-a', 'link-b']);
  });

  it('with another address waits as long as that one has to', async () => {
    recordVerificationResend('b@parkio.test');
    const { link } = await open(CheckEmailScreen, { email: 'a@parkio.test' });
    expect(screen.getByRole('button', { name: /^Tekrar gönder \((1:00|0:5\d)\)$/ })).toBeDisabled();
    await link({ email: 'b@parkio.test' });
    expect(screen.getByRole('button', { name: /^Tekrar gönder \((5:00|4:5\d)\)$/ })).toBeDisabled();
  });

  // This page keeps nothing but the request for its link, so it is left as it is.
  it('that confirms an address is asked for each time', async () => {
    const { link } = await open(VerifyEmailScreen, { token: 'link-a' });
    expect(heading(tr['auth.verify.successTitle'])).toBeOnTheScreen();
    const second = later();
    mocked(authApi.verifyEmail).mockReturnValue(second.promise);
    await link({ token: 'link-b' });
    expect(heading(tr['auth.verify.successTitle'])).toBeNull();
    expect(mocked(authApi.verifyEmail).mock.calls).toEqual([[{ token: 'link-a' }], [{ token: 'link-b' }]]);
  });
});

/** The system takes it to a page that opens. Here none opens, and what held it has gone. */
describe('a screen reader', () => {
  let said: () => string[];
  /** What the title says when the reader comes to it. */
  let read: string[];
  beforeEach(() => {
    said = listenOnIos();
    read = [];
    jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation((title, event) => {
      if (event === 'focus') read.push((title as unknown as { props: { children: string } }).props.children);
    });
  });

  it.each<[string, ComponentType, Address, Address, string]>([
    ['the other spot', SpotDetailScreen, { id: 'a' }, { id: 'b' }, 'Sokak b'],
    ['the other car park', FacilityScreen, { id: 'a' }, { id: 'b' }, 'Otopark b'],
    ['the other case', ModerationCaseScreen, { id: 'a' }, { id: 'b' }, tr['mod.case.title']],
    ['the decisions', ReportsScreen, {}, { caseId: 'case-a' }, tr['reports.title']],
    ['the other link of a mail', ResetPasswordScreen, { token: 'a' }, { token: 'b' }, tr['auth.reset.title']],
    ['the other address', CheckEmailScreen, { email: 'a' }, { email: 'b' }, tr['auth.checkEmail.title']],
  ])('goes to the title of %s, once', async (_what, Page, first, next, title) => {
    const { link } = await open(Page, first);
    expect(read).toEqual([]);
    await link(next);
    expect(read).toEqual([title]);
    expect(heading(title)!.props.accessible).toBe(true);
    expect(said()).toEqual([]);
  });

  it('hears nothing of the spot that went, also when its answer comes late', async () => {
    const { link, queryClient } = await open(SpotDetailScreen, { id: 'a' });
    const late = later();
    mocked(parkingApi.getSpot).mockReturnValueOnce(late.promise);
    act(() => void queryClient.refetchQueries({ queryKey: parkingKeys.spot('a'), exact: true }).catch(() => undefined));
    await link({ id: 'b' });
    await late.refuse(gone());
    expect(heading('Sokak b')).toBeOnTheScreen();
    expect(said()).toEqual([]);
  });

  it('hears that the other spot did not load, and goes to its title when it comes after all', async () => {
    const { link, queryClient } = await open(SpotDetailScreen, { id: 'a' });
    mocked(parkingApi.getSpot).mockImplementation(async () => Promise.reject(down()));
    await link({ id: 'b' });
    expect(said()).toEqual([tr['spot.loadError']]);
    expect(read).toEqual([]);
    mocked(parkingApi.getSpot).mockImplementation(async (id: string) => spot(id));
    await act(() => queryClient.refetchQueries({ queryKey: parkingKeys.spot('b'), exact: true }));
    await answered();
    expect(said()).toEqual([tr['spot.loadError'], tr['common.loaded']]);
    expect(read).toEqual(['Sokak b']);
  });
});
