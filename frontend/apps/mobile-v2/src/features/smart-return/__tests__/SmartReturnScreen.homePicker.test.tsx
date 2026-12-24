import { DeviceEventEmitter, Platform, StyleSheet } from 'react-native';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { DEFAULT_MAP_CENTER, type LatLng } from '@parkio/geo';
import { NetworkError } from '@parkio/api-client';
import type { SmartReturnSettings } from '@parkio/types';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import * as api from '@/services/api';
import SmartReturnScreen from '../../../../app/(main)/smart-return';

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: false, smartParkingAssistant: false },
  },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  usersApi: {
    getSmartReturn: jest.fn(),
    updateSmartReturnSettings: jest.fn(),
  },
}));

/** Where the map stands: its first centre, then where the driver moved it. */
interface MockMapProps {
  initialCenter: LatLng;
  onMoveEnd: (event: LatLng & { byGesture: boolean }) => void;
}
const mockMap: {
  shown: LatLng | null;
  move: (center: LatLng, byGesture?: boolean) => void;
  restart: () => void;
} = { shown: null, move: () => undefined, restart: () => undefined };
jest.mock('@/features/map/MapSurface', () => {
  const ReactLocal = jest.requireActual<typeof import('react')>('react');
  const ReactNative = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MapSurface: ReactLocal.forwardRef(({ initialCenter, onMoveEnd }: MockMapProps, _ref) => {
      ReactLocal.useEffect(() => {
        mockMap.shown = initialCenter;
        mockMap.move = (center, byGesture = true) => {
          mockMap.shown = center;
          onMoveEnd({ ...center, byGesture });
        };
        // The real map reads its first centre once.
      }, []);
      ReactLocal.useEffect(() => {
        // ... and again when it had to restart: dark mode, a renderer that the system ended.
        mockMap.restart = () => {
          mockMap.shown = initialCenter;
        };
      });
      return <ReactNative.View testID="map-surface" />;
    }),
  };
});

let mockPosition: { lat: number; lng: number } | null = null;
jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({
    status: 'granted',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position: mockPosition,
    accuracy: null,
    request: jest.fn(async () => null),
    refresh: jest.fn(async () => null),
  }),
}));

const mockToast = jest.fn();
jest.mock('@/providers/ToastProvider', () => ({ useToast: () => ({ show: mockToast }) }));

const usersApi = api.usersApi as unknown as Record<string, jest.Mock>;

const settings = (home: LatLng | null): SmartReturnSettings => ({
  enabled: home !== null,
  homeLatitude: home?.lat ?? null,
  homeLongitude: home?.lng ?? null,
  homeLabel: home ? 'Ev' : null,
  defaultReturnTime: '18:30:00',
  reminderLeadMinutes: 15,
  lastPromptDate: null,
  todayStatus: 'UNKNOWN',
  todayExpectedReturnAt: null,
  todayReturnCheckCompletedAt: null,
  todayNotificationSentAt: null,
});

async function openPicker(home: LatLng | null) {
  usersApi.getSmartReturn.mockResolvedValue(settings(home));
  const view = renderWithProviders(<SmartReturnScreen />);
  fireEvent.press(await view.findByText('Haritadan seç'));
  return view;
}

/** The picker's own save button; the return time has one too. */
const saveButton = (view: Awaited<ReturnType<typeof openPicker>>) => {
  const buttons = view.getAllByRole('button', { name: 'Kaydet' });
  return buttons[buttons.length - 1];
};
const save = (view: Awaited<ReturnType<typeof openPicker>>) => fireEvent.press(saveButton(view));

const HOME = { lat: 38.4237, lng: 27.1428 };
const ELSEWHERE = { lat: 38.46, lng: 27.22 };

describe('Smart Return home picker (S-D8)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPosition = null;
    usersApi.updateSmartReturnSettings.mockResolvedValue(settings(HOME));
  });

  it('forgets a place that was looked at and cancelled', async () => {
    const view = await openPicker(HOME);
    act(() => mockMap.move(ELSEWHERE));
    // The screen under the picker has a back button too.
    const back = view.getAllByLabelText('Geri');
    fireEvent.press(back[back.length - 1]);
    expect(view.queryByTestId('map-surface')).toBeNull();
    fireEvent.press(view.getAllByText('Haritadan seç')[0]);
    expect(mockMap.shown).toEqual(HOME);
    save(view);
    await waitFor(() => expect(usersApi.updateSmartReturnSettings).toHaveBeenCalled());
    expect(usersApi.updateSmartReturnSettings.mock.calls[0][0]).toMatchObject({
      homeLatitude: HOME.lat,
      homeLongitude: HOME.lng,
    });
  });

  it('stores what the map shows when the position arrives after it opened', async () => {
    const view = await openPicker(null);
    expect(mockMap.shown).toEqual(DEFAULT_MAP_CENTER);
    mockPosition = ELSEWHERE;
    // Any render brings the position in, like the hook's own update.
    fireEvent.changeText(view.getByPlaceholderText('Etiket (örn. Ev)'), 'Ev');
    act(() => mockMap.move(HOME));
    save(view);
    await waitFor(() => expect(usersApi.updateSmartReturnSettings).toHaveBeenCalled());
    expect(usersApi.updateSmartReturnSettings.mock.calls[0][0]).toMatchObject({
      homeLatitude: mockMap.shown!.lat,
      homeLongitude: mockMap.shown!.lng,
    });
  });

  // MB-16: the map opens over the middle of the city when nothing is known of the driver.
  it('does not take the middle of an untouched map for a home', async () => {
    const view = await openPicker(null);
    expect(view.getByText('Haritayı kaydırarak pini evinizin üzerine getirin.')).toBeOnTheScreen();
    expect(saveButton(view)).toBeDisabled();
    // A map that only changed its size has not been moved by the driver.
    act(() => mockMap.move(DEFAULT_MAP_CENTER, false));
    save(view);
    expect(usersApi.updateSmartReturnSettings).not.toHaveBeenCalled();

    act(() => mockMap.move(ELSEWHERE));
    save(view);
    await waitFor(() => expect(usersApi.updateSmartReturnSettings).toHaveBeenCalledTimes(1));
    expect(usersApi.updateSmartReturnSettings.mock.calls[0][0]).toMatchObject({
      homeLatitude: ELSEWHERE.lat,
      homeLongitude: ELSEWHERE.lng,
    });
  });

  it('still shows the chosen place after the map had to restart, as in dark mode at dusk', async () => {
    await openPicker(HOME);
    act(() => mockMap.move(ELSEWHERE));
    mockMap.restart();
    expect(mockMap.shown).toEqual(ELSEWHERE);
  });

  it('lets the driver save the place where they are', async () => {
    mockPosition = ELSEWHERE;
    const view = await openPicker(null);
    save(view);
    await waitFor(() => expect(usersApi.updateSmartReturnSettings).toHaveBeenCalledTimes(1));
    expect(usersApi.updateSmartReturnSettings.mock.calls[0][0]).toMatchObject({ homeLatitude: ELSEWHERE.lat });
  });

  it('turns the feature on only when its switch asked for the home', async () => {
    const view = await openPicker(null);
    act(() => mockMap.move(HOME));
    save(view);
    await waitFor(() => expect(usersApi.updateSmartReturnSettings).toHaveBeenCalledTimes(1));
    expect(usersApi.updateSmartReturnSettings.mock.calls[0][0]).not.toHaveProperty('enabled');
    view.unmount();

    usersApi.getSmartReturn.mockResolvedValue(settings(null));
    const again = renderWithProviders(<SmartReturnScreen />);
    fireEvent.press(await again.findByLabelText(tr['smartReturn.master']));
    act(() => mockMap.move(HOME));
    save(again);
    await waitFor(() => expect(usersApi.updateSmartReturnSettings).toHaveBeenCalledTimes(2));
    expect(usersApi.updateSmartReturnSettings.mock.calls[1][0]).toMatchObject({ enabled: true });
  });

  it('keeps the chosen place on screen until it is saved, and sends it once for two presses', async () => {
    let fail: (reason: Error) => void = () => undefined;
    usersApi.updateSmartReturnSettings.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const view = await openPicker(null);
    act(() => mockMap.move(ELSEWHERE));
    save(view);
    save(view);
    await act(async () => fail(new NetworkError()));
    expect(usersApi.updateSmartReturnSettings).toHaveBeenCalledTimes(1);
    expect(view.getByText(tr['common.error.network'])).toBeOnTheScreen();
    expect(view.getByTestId('map-surface')).toBeOnTheScreen();

    save(view);
    await waitFor(() => expect(view.queryByTestId('map-surface')).not.toBeOnTheScreen());
    expect(usersApi.updateSmartReturnSettings.mock.calls[1]).toEqual(usersApi.updateSmartReturnSettings.mock.calls[0]);
  });

  it('still says that the save failed when the driver has closed the picker', async () => {
    let fail: (reason: Error) => void = () => undefined;
    usersApi.updateSmartReturnSettings.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const view = await openPicker(HOME);
    save(view);
    const back = view.getAllByLabelText('Geri');
    fireEvent.press(back[back.length - 1]);
    expect(view.queryByTestId('map-surface')).toBeNull();

    await act(async () => fail(new NetworkError()));

    expect(mockToast.mock.calls).toEqual([[tr['common.error.network'], 'error']]);
  });

  // MM-18
  it('says that no position came when the locate button finds none', async () => {
    const view = await openPicker(HOME);
    expect(view.queryByText(tr['share.gps.unavailable'])).toBeNull();
    await act(async () => {
      fireEvent.press(view.getByLabelText(tr['share.location.useMyLocation']));
    });
    expect(view.getByText(tr['share.gps.unavailable'])).toBeOnTheScreen();
    // The text makes the map smaller, and MapLibre reports that as a move.
    act(() => mockMap.move(HOME, false));
    expect(view.getByText(tr['share.gps.unavailable'])).toBeOnTheScreen();
    act(() => mockMap.move(ELSEWHERE));
    expect(view.queryByText(tr['share.gps.unavailable'])).toBeNull();
  });

  it('keeps the name field above the keyboard, which covers a modal window', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const view = await openPicker(HOME);
    const area = view.getByTestId('home-picker-keyboard');
    expect(area).toContainElement(view.getByPlaceholderText('Etiket (örn. Ev)'));
    const keyboardAt = (event: string, screenY: number) =>
      act(async () => {
        DeviceEventEmitter.emit(event, { duration: 0, easing: 'keyboard', endCoordinates: { screenY, height: 300 } });
      });
    const room = () => StyleSheet.flatten(view.getByTestId('home-picker-keyboard').props.style).paddingBottom ?? 0;
    await act(async () => {
      fireEvent(area, 'layout', {
        persist: () => undefined,
        nativeEvent: { layout: { x: 0, y: 60, width: 360, height: 700 } },
      });
    });
    await keyboardAt('keyboardDidShow', 500);
    expect(room()).toBe(260);
    // Android's hide event names a height without the system bars.
    await keyboardAt('keyboardDidHide', 684);
    expect(room()).toBe(0);
    jest.restoreAllMocks();
  });
});
