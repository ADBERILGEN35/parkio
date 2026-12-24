import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import { NetworkError } from '@parkio/api-client';
import type { ParkingSessionResponse } from '@parkio/types';
import { parkingKeys } from '@/data/keys';
import { ToastProvider } from '@/providers/ToastProvider';
import { parkingApi } from '@/services/api';
import { readJson, writeJson } from '@/services/jsonStore';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import TabsLayout from '../../../../app/(main)/(tabs)/_layout';
import MapScreen from '../../../../app/(main)/(tabs)/map';
import { usePlaceJustLeftStore } from '../placeJustLeftStore';
import { useShareSheetStore } from '../shareSheetStore';
import { useShareDraftStore } from '../state/shareDraftStore';

const mockPush = jest.fn();
const mockPhotoExists = jest.fn(() => true);
/** The focus effects of the map: running one again brings the map to the front, its cleanup covers it. */
const mockFocusEffects = new Set<() => void | (() => void)>();

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: false, smartParkingAssistant: false },
  },
}));
jest.mock('expo-router', () => {
  function Tabs() {
    return null;
  }
  Tabs.Screen = function TabScreen() {
    return null;
  };
  return {
    Tabs,
    usePathname: () => '/map',
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
    useLocalSearchParams: () => ({}),
    useNavigation: () => ({ setParams: jest.fn() }),
    useFocusEffect: (effect: () => void | (() => void)) => void mockFocusEffects.add(effect),
  };
});
jest.mock('@/features/map/MapSurface', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLocal = require('react');
  return {
    MapSurface: ReactLocal.forwardRef((_props: object, ref: React.Ref<unknown>) => {
      ReactLocal.useImperativeHandle(ref, () => ({
        flyTo: jest.fn(),
        jumpTo: jest.fn(),
        retry: jest.fn(),
        setUserLocation: jest.fn(),
        setSpots: jest.fn(),
        setSelected: jest.fn(),
        setMunicipalFacilities: jest.fn(),
        setSelectedMunicipal: jest.fn(),
        setDestinationMarker: jest.fn(),
        setParkedCarMarker: jest.fn(),
        setRecommendedHighlights: jest.fn(),
      }));
      return null;
    }),
  };
});
jest.mock('@gorhom/bottom-sheet', () => ({
  __esModule: true,
  default: () => null,
  BottomSheetFlatList: () => null,
}));
jest.mock('@/features/map/MapSearchOverlay', () => ({ MapSearchOverlay: () => null }));
jest.mock('@/features/map/MapAreaStatusSheet', () => ({
  ...jest.requireActual('@/features/map/MapAreaStatusSheet'),
  MapAreaStatusSheet: () => null,
}));
jest.mock('@/features/map/SpotSheet', () => ({ SpotSheet: () => null }));
jest.mock('@/features/map/MunicipalFacilitySheet', () => ({ MunicipalFacilitySheet: () => null }));
jest.mock('@/features/map/hooks', () => ({
  ...jest.requireActual('@/features/map/hooks'),
  useLocation: () => ({
    status: 'granted',
    canAskAgain: true,
    position: { lat: 38.5, lng: 27.2 },
    accuracy: 12,
    error: null,
    request: jest.fn(async () => null),
    refresh: jest.fn(async () => null),
  }),
  useAccessPolicy: () => ({ data: null }),
  useNearbySpots: () => ({
    data: [],
    isSuccess: true,
    isError: false,
    isFetching: false,
    isPlaceholderData: false,
    fetchStatus: 'idle',
    error: null,
    refetch: jest.fn(),
    dataUpdatedAt: 0,
  }),
}));
jest.mock('@/features/smart-return/useSmartReturn', () => ({
  useSmartReturn: () => ({ data: null }),
  useSmartReturnMutations: () => ({
    leftByCar: { isPending: false, mutateAsync: jest.fn() },
    notByCar: { isPending: false, mutateAsync: jest.fn() },
  }),
  todayAt: jest.fn(),
  todayKey: () => '2026-12-24',
}));
jest.mock('@/features/smart-return/MorningPromptModal', () => ({ MorningPromptModal: () => null }));
jest.mock('@/features/parking/ParkHereStartControl', () => ({ ParkHereStartControl: () => null }));
jest.mock('@/components/navigation/AppTabBar', () => ({ AppTabBar: () => null }));
jest.mock('@/features/share/prepareImage', () => ({
  deleteAppOwnedDraftPhoto: jest.fn(),
  deleteDraftPhoto: jest.fn(),
  draftPhotoExists: () => mockPhotoExists(),
}));
jest.mock('@/services/api', () => ({
  parkingApi: {
    getActiveParkingSession: jest.fn(),
    getParkingSessionLifecycleConfig: jest.fn(async () => ({ confirmAfterMs: 86_400_000 })),
    completeParkingSession: jest.fn(),
    cancelParkingSession: jest.fn(),
    getParkingSessionHistory: jest.fn(),
  },
}));

const api = jest.mocked(parkingApi);
const NOW = Date.parse('2026-12-24T09:00:00Z');
const minutes = (count: number) => count * 60_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const PLACE = { latitude: 38.4237, longitude: 27.1428 };
const parked: ParkingSessionResponse = {
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'ACTIVE',
  parkingSource: 'MANUAL',
  startedAt: ago(minutes(40)),
  endedAt: null,
  ...PLACE,
  estimatedFee: null,
  lastConfirmedAt: ago(minutes(40)),
  completionType: null,
};
/** The record of a community spot that this driver took; its undo window has closed. */
const claimed: ParkingSessionResponse = {
  ...parked,
  parkingSource: 'COMMUNITY',
  spotId: '0b8f6c3a-0000-4000-8000-000000000001',
  claimUndoableUntil: ago(minutes(35)),
};
const ended = (record: ParkingSessionResponse, over: Partial<ParkingSessionResponse> = {}) => ({
  ...record,
  status: 'COMPLETED' as const,
  endedAt: new Date(NOW).toISOString(),
  completionType: 'MANUAL' as const,
  claimUndoableUntil: null,
  ...over,
});

const TITLE = 'Ayrıldığınız park yerini paylaşın';
/** Also while a sheet covers the map: gone means gone, not hidden. */
const offer = () => screen.queryByText(TITLE, { includeHiddenElements: true });
const press = async (name: string) => fireEvent.press(await screen.findByRole('button', { name }));
const draft = () => useShareDraftStore.getState();
const PHOTO = { uri: 'file://draft.jpg', width: 10, height: 10 };

/** The server ends the record: there is none running from now on. */
const endsWith = (answer: ParkingSessionResponse) => async () => {
  api.getActiveParkingSession.mockResolvedValue(null);
  return answer;
};
/** It ends too, but nobody hears of it. The app then asks what is running, which takes a moment. */
const answerLost = async () => {
  api.getActiveParkingSession.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return null;
  });
  throw new NetworkError('lost');
};

async function openMap(record: ParkingSessionResponse = parked) {
  api.getActiveParkingSession.mockResolvedValue(record);
  const view = renderWithProviders(
    <ToastProvider>
      <MapScreen />
      <TabsLayout />
    </ToastProvider>,
  );
  await screen.findByTestId('active-parking-session');
  return view;
}

async function leave() {
  await press('Ayrıldım');
  await press('Evet, ayrıldım');
}

/** Asks for a yes or no: a failed look that prints the element with all its parents takes a second. */
const untilGone = (find: () => unknown) => waitFor(() => expect(find() === null).toBe(true));

async function parkingCardGone() {
  await untilGone(() => screen.queryByTestId('active-parking-session'));
  // What follows the end of the record, such as the history after a lost answer.
  await act(async () => jest.advanceTimersByTime(1000));
}

/** Product question (b): the place just left is what a driver knows best, and nobody asked for it. */
describe('the place just left', () => {
  let said: jest.SpyInstance;
  /** What VoiceOver was told of the offer. */
  const offersSaid = () => said.mock.calls.flat().filter((words) => words.startsWith(TITLE));

  beforeEach(async () => {
    jest.clearAllMocks();
    mockFocusEffects.clear();
    mockPhotoExists.mockReturnValue(true);
    jest.useFakeTimers({ now: NOW });
    said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    await writeJson('locale', 'tr');
    act(() => {
      usePlaceJustLeftStore.getState().forget();
      draft().reset();
      useShareSheetStore.setState({ visible: false, entry: 'unknown' });
      useAuthStore.setState({
        status: 'authenticated',
        user: { id: 'user-1', email: 'user@example.test', displayName: 'A', roles: ['USER'] } as never,
        sessionEpoch: 1,
      });
    });
    api.completeParkingSession.mockImplementation(endsWith(ended(parked)));
  });

  afterEach(() => {
    cleanup();
    onlineManager.setOnline(true);
    said.mockRestore();
    jest.useRealTimers();
  });

  it.each([
    [
      'tr',
      ['Ayrıldım', 'Evet, ayrıldım'],
      [TITLE, 'Yer hâlâ boşsa fotoğrafını çekin; konumu hazır.'],
      ['Paylaş', 'Kapat'],
    ],
    [
      'en',
      ['I left', 'Yes, I left'],
      ['Share the spot you just left', 'If it is still free, take a photo; its location is already set.'],
      ['Share', 'Close'],
    ],
  ])('is offered for sharing, in the words of the app (%s)', async (locale, buttons, words, choices) => {
    await writeJson('locale', locale);
    await openMap();
    for (const name of buttons) await press(name);
    for (const text of words) expect(await screen.findByText(text)).toBeOnTheScreen();
    for (const name of choices) expect(screen.getByRole('button', { name })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: choices[0] })).toHaveProp('accessibilityHint', words[0]);
    // An offer, no question: the sheet and the wizard wait for the press.
    expect(useShareSheetStore.getState().visible).toBe(false);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it.each([
    ['Kamerayla çek', 'camera'],
    ['Galeriden seç', 'gallery'],
  ])('has its pin placed and its photo still to come (%s)', async (button, source) => {
    const logs = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation(() => undefined),
    );
    await openMap();
    await leave();
    await press('Paylaş');
    await press(button);

    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(main)/share', params: { source } });
    expect(draft()).toMatchObject({
      photo: null,
      location: PLACE,
      gpsAccuracy: null,
      manualLocationEdited: false,
      pinSource: 'just-left',
    });
    expect(offer()).toBeNull();
    // Where the driver was goes into no log, no address of a screen and, before the photo, no file.
    const lines = logs.flatMap((spy) => spy.mock.calls);
    logs.forEach((spy) => spy.mockRestore());
    expect(JSON.stringify([lines, mockPush.mock.calls])).not.toMatch(/38\.42|27\.14/);
    expect(await readJson('share-draft')).toBeNull();
  });

  it('takes the place of a pin that was left without a photo', async () => {
    act(() => draft().setLocation({ latitude: 38.6, longitude: 27.6 }, { manual: true }));
    await openMap();
    await leave();
    await press('Paylaş');
    await press('Kamerayla çek');

    expect(draft()).toMatchObject({ location: PLACE, manualLocationEdited: false });
  });

  it.each([
    ['its photo is too old', { photo: true, minutesAgo: 31, fileThere: true }],
    ['the file of its photo is gone', { photo: true, minutesAgo: 5, fileThere: false }],
    ['it has words only', { photo: false, minutesAgo: 5, fileThere: true }],
  ])('takes the place of the pin of a draft that goes on without a photo (%s)', async (_why, old) => {
    mockPhotoExists.mockReturnValue(old.fileThere);
    act(() => {
      jest.setSystemTime(NOW - minutes(old.minutesAgo));
      if (old.photo) draft().setPhoto(PHOTO);
      else draft().setDescription('Eczanenin önü');
      draft().setLocation({ latitude: 38.6, longitude: 27.6 }, { manual: true });
      useShareDraftStore.setState({ resumableDraft: true });
      jest.setSystemTime(NOW);
    });
    await openMap();
    await leave();
    await press('Paylaş');
    await press('Devam et');

    expect(mockPush).toHaveBeenCalledWith('/(main)/share');
    expect(draft()).toMatchObject({ photo: null, location: PLACE, manualLocationEdited: false, pinSource: 'just-left' });
    expect(offer()).toBeNull();
  });

  it('waits half an hour for its photo: a later one shows another place', async () => {
    await openMap();
    await leave();
    await press('Paylaş');
    await press('Kamerayla çek');
    const photoAt = (minute: number) =>
      act(() => {
        jest.setSystemTime(NOW + minutes(minute));
        draft().setPhoto(PHOTO);
      });
    photoAt(29);
    expect(draft().location).toEqual(PLACE);
    photoAt(31);
    expect(draft().location).toBeNull();
  });

  it.each([
    ['goes on', true, 'Devam et'],
    ['gets another photo', false, 'Kamerayla çek'],
  ])('leaves a draft with a photo where it is, and stays on offer (the draft %s)', async (_case, resumableDraft, button) => {
    const elsewhere = { latitude: 38.6, longitude: 27.6 };
    act(() => {
      draft().setPhoto(PHOTO);
      draft().setLocation(elsewhere, { manual: true });
      useShareDraftStore.setState({ resumableDraft });
    });
    await openMap();
    await leave();
    await press('Paylaş');
    await press(button);

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(draft().location).toEqual(elsewhere);
    expect(offer()).toBeOnTheScreen();
  });

  it('is read out where it can be found: on the map, not on a page that covers it', async () => {
    const mapInFront = () => [...mockFocusEffects].map((effect) => effect());
    const coverMap = () => mapInFront().forEach((cover) => (typeof cover === 'function' ? cover() : undefined));
    await openMap();
    act(coverMap);
    await leave();
    await parkingCardGone();
    expect(offersSaid()).toEqual([]);

    act(() => void mapInFront());
    expect(offersSaid()).toEqual([`${TITLE}. Yer hâlâ boşsa fotoğrafını çekin; konumu hazır.`]);
  });

  it('is not put into a share that starts elsewhere', async () => {
    await openMap();
    await leave();
    await screen.findByText(TITLE);
    act(() => useShareSheetStore.getState().open('tab-bar'));
    await press('Kamerayla çek');

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(draft().location).toBeNull();
  });

  describe('goes', () => {
    it('with "Kapat"', async () => {
      await openMap();
      await leave();
      await screen.findByText(TITLE);
      await press('Kapat');
      expect(offer()).toBeNull();
    });

    it('five minutes after the press, however late the answer came', async () => {
      api.completeParkingSession.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, minutes(2)));
        return endsWith(ended(parked))();
      });
      await openMap();
      await leave();
      await act(async () => jest.advanceTimersByTime(minutes(2)));
      expect(await screen.findByText(TITLE)).toBeOnTheScreen();

      await act(async () => jest.advanceTimersByTime(minutes(2.5)));
      expect(offer()).toBeOnTheScreen();
      await act(async () => jest.advanceTimersByTime(minutes(1)));
      expect(offer()).toBeNull();
    });

    it('but not from under the sheet that was opened for it', async () => {
      await openMap();
      await leave();
      await press('Paylaş');
      await act(async () => jest.advanceTimersByTime(minutes(6)));
      await press('Kamerayla çek');
      expect(draft().location).toEqual(PLACE);
    });

    it('with the next parking record, for good', async () => {
      const { queryClient } = await openMap();
      await leave();
      await screen.findByText(TITLE);
      const next = { ...parked, id: '5f0c7c1e-0000-4000-8000-000000000002', startedAt: new Date(NOW).toISOString() };
      act(() => void queryClient.setQueryData(parkingKeys.activeSession(), next));
      await untilGone(offer);

      act(() => void queryClient.setQueryData(parkingKeys.activeSession(), null));
      await parkingCardGone();
      expect(offer()).toBeNull();
    });
  });

  it('is offered too after a claim whose window has closed', async () => {
    api.completeParkingSession.mockImplementation(endsWith(ended(claimed)));
    await openMap(claimed);
    await leave();
    expect(await screen.findByText(TITLE)).toBeOnTheScreen();
  });

  it('is offered once the history says that the claim ended, when the answer itself was lost', async () => {
    api.completeParkingSession.mockImplementation(answerLost);
    api.getParkingSessionHistory.mockResolvedValue({ items: [ended(claimed)], nextCursor: null });
    await openMap(claimed);
    await leave();
    expect(await screen.findByText(TITLE)).toBeOnTheScreen();
  });

  describe('is not offered', () => {
    const end = async (button: string, confirm: string) => {
      await press(button);
      await press(confirm);
      await parkingCardGone();
      expect(offer()).toBeNull();
    };

    it('after "İptal": the driver was never parked there', async () => {
      api.cancelParkingSession.mockImplementation(endsWith(ended(parked, { status: 'CANCELLED' })));
      await openMap();
      await end('İptal', 'İptal et');
      expect(api.cancelParkingSession).toHaveBeenCalledTimes(1);
    });

    it.each(['SPOT_REOPENED', 'SPOT_STAYS_TAKEN'] as const)('when leaving gave a claim back (%s)', async (claimUndoResult) => {
      api.completeParkingSession.mockImplementation(endsWith(ended(claimed, { status: 'CANCELLED', claimUndoResult })));
      await openMap(claimed);
      await end('Ayrıldım', 'Evet, ayrıldım');
      expect(api.completeParkingSession).toHaveBeenCalledTimes(1);
    });

    it('after "Zaten ayrıldım": that can be a day ago', async () => {
      await openMap({ ...parked, startedAt: ago(minutes(1500)), lastConfirmedAt: ago(minutes(1500)) });
      await end('Zaten ayrıldım', 'Evet, bitir');
      expect(api.completeParkingSession).toHaveBeenCalledTimes(1);
    });

    it('when it ended more than five minutes after the press, not even for a moment', async () => {
      await openMap();
      onlineManager.setOnline(false);
      await leave();
      await screen.findByRole('button', { name: 'Tekrar dene' });
      jest.setSystemTime(NOW + minutes(6));
      onlineManager.setOnline(true);
      await press('Tekrar dene');
      await parkingCardGone();

      expect(api.completeParkingSession).toHaveBeenCalledTimes(1);
      expect(offersSaid()).toEqual([]);
      expect(offer()).toBeNull();
    });

    it('when the answer was lost and only the record is gone', async () => {
      api.completeParkingSession.mockImplementation(answerLost);
      await openMap();
      await end('Ayrıldım', 'Evet, ayrıldım');
      expect(api.completeParkingSession).toHaveBeenCalledTimes(1);
    });
  });
});
