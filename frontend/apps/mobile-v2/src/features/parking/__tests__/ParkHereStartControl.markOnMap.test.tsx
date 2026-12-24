import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { DEFAULT_MAP_CENTER, type LatLng } from '@parkio/geo';
import { NetworkError, toParkioError } from '@parkio/api-client';
import { parkingKeys } from '@/data/keys';
import type { LocationState } from '@/features/map/hooks';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import * as api from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
import { acquireParkingPosition, type ParkingFixResult } from '../acquireParkingPosition';
import { keepParkedCarCopy, useParkedCarCopyStore } from '../parkedCarCopy';
import { ParkHereStartControl } from '../ParkHereStartControl';

jest.mock('@/services/api', () => ({
  parkingApi: { startParkingSession: jest.fn(), getActiveParkingSession: jest.fn() },
  geocodingApi: { searchPlacesResponse: jest.fn() },
}));
jest.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: jest.fn() }));
// How a position is read and judged has its own tests; here is what the driver can do without one.
jest.mock('../acquireParkingPosition', () => ({ acquireParkingPosition: jest.fn() }));

const mockToast = jest.fn();
jest.mock('@/providers/ToastProvider', () => ({ useToast: () => ({ show: mockToast }) }));

/** The picker's map: where it stands, and the driver's finger on it. */
interface MockMapProps {
  initialCenter: LatLng;
  onMoveEnd: (event: LatLng & { zoom: number; byGesture: boolean }) => void;
}
const mockMap: {
  shown: LatLng | null;
  move: (to: LatLng, byGesture?: boolean) => void;
  restart: () => void;
} = { shown: null, move: () => undefined, restart: () => undefined };
jest.mock('@/features/map/MapSurface', () => {
  const ReactLocal = jest.requireActual<typeof import('react')>('react');
  const ReactNative = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MapSurface: ReactLocal.forwardRef(({ initialCenter, onMoveEnd }: MockMapProps, ref) => {
      ReactLocal.useImperativeHandle(ref, () => ({
        flyTo: ({ lat, lng }: LatLng) => {
          mockMap.shown = { lat, lng };
        },
      }));
      const start = () => {
        mockMap.shown = initialCenter;
      };
      // The real map reads its first centre when it starts, and after it had to restart.
      const first = ReactLocal.useRef(start);
      ReactLocal.useEffect(() => first.current(), []);
      ReactLocal.useEffect(() => {
        mockMap.restart = start;
        mockMap.move = (to, byGesture = true) => {
          mockMap.shown = to;
          onMoveEnd({ ...to, zoom: 17, byGesture });
        };
      });
      return <ReactNative.View testID="map-surface" />;
    }),
  };
});

const startParkingSession = api.parkingApi.startParkingSession as jest.Mock;
const getActiveParkingSession = api.parkingApi.getActiveParkingSession as jest.Mock;
const searchPlaces = api.geocodingApi.searchPlacesResponse as jest.Mock;
const readPosition = acquireParkingPosition as jest.Mock<Promise<ParkingFixResult>>;

const LOOKING_AT = { lat: 38.45, lng: 27.2 };
const CAR = { lat: 38.4237, lng: 27.1428 };
const ROUGH = { latitude: 38.4301, longitude: 27.1502, accuracy: 240 };

const running = ({ lat, lng }: LatLng) => ({
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'ACTIVE' as const,
  parkingSource: 'MANUAL' as const,
  startedAt: new Date().toISOString(),
  endedAt: null,
  latitude: lat,
  longitude: lng,
  estimatedFee: null,
  lastConfirmedAt: null,
  completionType: null,
});

function location(permission: { given: boolean; canAskAgain: boolean }): LocationState {
  return {
    status: permission.given ? 'granted' : 'denied',
    canAskAgain: permission.canAskAgain,
    getCanAskAgain: () => permission.canAskAgain,
    position: null,
    accuracy: null,
    getAccuracy: () => null,
    requestPermission: jest.fn(async () => permission.given),
    request: jest.fn(async () => null),
    refresh: jest.fn(async () => null),
  };
}
const ALLOWED = { given: true, canAskAgain: true };

function openControl(permission = ALLOWED) {
  return renderWithProviders(
    <ParkHereStartControl location={location(permission)} mapView={LOOKING_AT} />,
  );
}

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

async function parkWithoutPosition() {
  const view = openControl();
  fireEvent.press(await screen.findByRole('button', { name: 'Park ettim' }));
  fireEvent.press(await screen.findByRole('button', { name: 'Haritada işaretle' }));
  expect(await screen.findByText('Arabanız nerede?')).toBeOnTheScreen();
  return view;
}

const swipeTo = (place: LatLng) => act(() => mockMap.move(place));
const save = () => press('Bu yeri kaydet');
const sent = (call = 0) => startParkingSession.mock.calls[call];

describe('"Park ettim" without a usable position (D-P18)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useOnlineStatus as jest.Mock).mockReturnValue(true);
    readPosition.mockResolvedValue({ ok: false, reason: 'unavailable' });
    getActiveParkingSession.mockResolvedValue(null);
    startParkingSession.mockImplementation(async ({ latitude, longitude }) =>
      running({ lat: latitude, lng: longitude }),
    );
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'user@example.test', displayName: 'A', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
  });

  it('offers the map, and starts from the place the driver marks there', async () => {
    const view = await parkWithoutPosition();
    // Where the driver was looking, and nothing is marked yet.
    expect(mockMap.shown).toEqual(LOOKING_AT);
    expect(screen.getByRole('button', { name: 'Bu yeri kaydet' })).toBeDisabled();

    swipeTo(CAR);
    save();

    await waitFor(() => expect(startParkingSession).toHaveBeenCalledTimes(1));
    expect(sent()[0]).toEqual({ latitude: CAR.lat, longitude: CAR.lng });
    await waitFor(() => expect(screen.queryByText('Arabanız nerede?')).not.toBeOnTheScreen());
    expect(mockToast).toHaveBeenCalledWith('Park konumunuz kaydedildi.', 'success');
    expect(view.queryClient.getQueryData(parkingKeys.activeSession())).toMatchObject({ status: 'ACTIVE' });
  });

  it.each<[string, string, ParkingFixResult | null, boolean]>([
    ['the question was refused', 'Konum gerekli', null, true],
    ['the settings refuse it', 'Konum gerekli', null, false],
    ['the exact position is off', 'Hassas konum kapalı', { ok: false, reason: 'approximate' }, true],
    ['no position is found', 'Konum alınamadı', { ok: false, reason: 'unavailable' }, true],
    ['it takes too long', 'Konum zaman aşımına uğradı', { ok: false, reason: 'timeout' }, true],
    [
      'the position is too rough',
      'Konum yeterince kesin değil',
      { ok: false, reason: 'inaccurate', rough: null },
      true,
    ],
  ])('offers the map when %s', async (_case, title, fix, canAskAgain) => {
    if (fix) readPosition.mockResolvedValue(fix);
    openControl(fix ? ALLOWED : { given: false, canAskAgain });
    fireEvent.press(await screen.findByRole('button', { name: 'Park ettim' }));

    expect(await screen.findByText(title)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Haritada işaretle' })).toBeOnTheScreen();
  });

  it.each([
    [400, 'Başlatılamadı'],
    [503, 'Park kaydı doğrulanamadı'],
  ])('does not offer it where a marked place would not help either (%i)', async (status, title) => {
    readPosition.mockResolvedValue({ ok: true, latitude: CAR.lat, longitude: CAR.lng });
    startParkingSession.mockRejectedValue(toParkioError(status, undefined));
    openControl();
    fireEvent.press(await screen.findByRole('button', { name: 'Park ettim' }));

    expect(await screen.findByText(title)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Haritada işaretle' })).toBeNull();
  });

  describe('a rough position', () => {
    beforeEach(() => readPosition.mockResolvedValue({ ok: false, reason: 'inaccurate', rough: ROUGH }));

    it('is marked from the start, with how wrong it can be, and can be saved as it is', async () => {
      await parkWithoutPosition();
      expect(screen.getByText(/yaklaşık 240 m hata payıyla/)).toBeOnTheScreen();
      expect(mockMap.shown).toEqual({ lat: ROUGH.latitude, lng: ROUGH.longitude });

      save();

      await waitFor(() => expect(startParkingSession).toHaveBeenCalledTimes(1));
      expect(sent()[0]).toEqual({ latitude: ROUGH.latitude, longitude: ROUGH.longitude });
    });

    it('gives way to the place the driver moves the pin to', async () => {
      await parkWithoutPosition();
      swipeTo(CAR);
      expect(screen.getByText('Arabanızın yeri işaretlendi.')).toBeOnTheScreen();
      save();
      await waitFor(() => expect(startParkingSession).toHaveBeenCalledTimes(1));
      expect(sent()[0]).toEqual({ latitude: CAR.lat, longitude: CAR.lng });
    });

    it('is not offered as the car minutes later: the driver may have driven on', async () => {
      openControl();
      fireEvent.press(await screen.findByRole('button', { name: 'Park ettim' }));
      const offer = await screen.findByRole('button', { name: 'Haritada işaretle' });
      const later = Date.now() + 3 * 60_000;
      const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
      fireEvent.press(offer);
      clock.mockRestore();

      expect(await screen.findByText(/pini arabanızın üzerine getirin/)).toBeOnTheScreen();
      expect(screen.queryByText(/hata payıyla/)).toBeNull();
      expect(mockMap.shown).toEqual(LOOKING_AT);
      expect(screen.getByRole('button', { name: 'Bu yeri kaydet' })).toBeDisabled();
    });

    it('is not offered when a later try ends without any position', async () => {
      openControl();
      fireEvent.press(await screen.findByRole('button', { name: 'Park ettim' }));
      expect(await screen.findByText('Konum yeterince kesin değil')).toBeOnTheScreen();
      readPosition.mockResolvedValue({ ok: false, reason: 'timeout' });
      press('Tekrar dene');
      expect(await screen.findByText('Konum zaman aşımına uğradı')).toBeOnTheScreen();
      press('Haritada işaretle');

      expect(await screen.findByText('Arabanız nerede?')).toBeOnTheScreen();
      expect(mockMap.shown).toEqual(LOOKING_AT);
      expect(screen.getByRole('button', { name: 'Bu yeri kaydet' })).toBeDisabled();
    });
  });

  it('takes a move of the app, or of a resized map, for no answer', async () => {
    await parkWithoutPosition();
    act(() => mockMap.move(CAR, false));
    expect(screen.getByRole('button', { name: 'Bu yeri kaydet' })).toBeDisabled();
  });

  it('shows the marked place again when the map had to restart, as in dark mode at dusk', async () => {
    await parkWithoutPosition();
    act(() => mockMap.restart());
    expect(mockMap.shown).toEqual(LOOKING_AT);
    swipeTo(CAR);
    act(() => mockMap.restart());
    expect(mockMap.shown).toEqual(CAR);
  });

  it('finds the place by its name too', async () => {
    searchPlaces.mockResolvedValue({
      results: [
        {
          id: 'place-1',
          primary: 'Konak Pier',
          secondary: 'Akdeniz Mahallesi',
          province: 'İzmir',
          displayName: 'Konak Pier, Akdeniz Mahallesi, İzmir',
          lat: CAR.lat,
          lng: CAR.lng,
        },
      ],
    });
    await parkWithoutPosition();
    fireEvent.changeText(screen.getByLabelText('Adres veya yer ara'), 'Konak Pier');
    fireEvent.press(await screen.findByRole('button', { name: /^Konak Pier/ }));

    expect(mockMap.shown).toEqual(CAR);
    expect(screen.queryByRole('button', { name: /^Konak Pier/ })).toBeNull();
    save();
    await waitFor(() => expect(screen.queryByText('Arabanız nerede?')).not.toBeOnTheScreen());
    expect(sent()[0]).toEqual({ latitude: CAR.lat, longitude: CAR.lng });
    // The server is not told the name; the copy of the record on this phone has it.
    await keepParkedCarCopy(running(CAR));
    expect(useParkedCarCopyStore.getState().copy?.placeName).toBe('Konak Pier');
  });

  it('says which result is a car park, as the search of the map does', async () => {
    searchPlaces.mockResolvedValue({
      results: [
        {
          id: 'place-2',
          primary: 'Bostanlı Katlı',
          secondary: 'İzmir',
          province: 'İzmir',
          displayName: 'Bostanlı Katlı, İzmir',
          lat: CAR.lat,
          lng: CAR.lng,
          kind: 'CAR_PARK',
        },
      ],
      degraded: true,
    });
    await parkWithoutPosition();
    fireEvent.changeText(screen.getByLabelText('Adres veya yer ara'), 'Bostanlı');
    expect(await screen.findByText('Otopark · İzmir')).toBeOnTheScreen();
    // The place provider was busy: the server found only what it knows itself.
    expect(
      screen.getByText('Adres araması şu an yanıt vermiyor. Yalnızca bilinen otoparklar gösteriliyor.'),
    ).toBeOnTheScreen();
  });

  it('takes no text that is too long for the search, and says what to check when nothing is found', async () => {
    searchPlaces.mockResolvedValue({ results: [] });
    await parkWithoutPosition();
    const search = screen.getByLabelText('Adres veya yer ara');
    expect(search.props.maxLength).toBe(256);
    fireEvent.changeText(search, 'Konka Pier');
    expect(await screen.findByText('Sonuç bulunamadı Yazımı kontrol edin.')).toBeOnTheScreen();
  });

  describe('a save that fails', () => {
    afterEach(() => jest.restoreAllMocks());

    // AY-16: the map says it, and the card under it says the same words once the map is closed.
    it('is said once, also when the map is closed after it', async () => {
      const said = listenOnIos();
      const failure = 'Park kaydedilemedi. Tekrar deneyin.';
      startParkingSession.mockRejectedValueOnce(toParkioError(503, undefined));
      await parkWithoutPosition();
      swipeTo(CAR);
      const before = said().length;
      save();
      expect(await screen.findByRole('alert')).toHaveTextContent(failure);
      press('Geri');
      expect(screen.queryByText('Arabanız nerede?')).not.toBeOnTheScreen();
      expect(screen.getByText(failure)).toBeOnTheScreen();
      // Nothing of the card behind the map either, which shows meanwhile that it is saving.
      expect(said().slice(before)).toEqual([failure]);
    });

    it('says so in the picker, and the next press asks for the same start once more', async () => {
      startParkingSession.mockRejectedValueOnce(new NetworkError());
      await parkWithoutPosition();
      getActiveParkingSession.mockRejectedValue(new NetworkError());
      swipeTo(CAR);
      save();

      expect(await screen.findByRole('alert')).toHaveTextContent('Park kaydedilemedi. Tekrar deneyin.');
      expect(screen.getByText('Arabanız nerede?')).toBeOnTheScreen();
      save();
      await waitFor(() => expect(startParkingSession).toHaveBeenCalledTimes(2));
      // The first answer was only lost: the same key cannot start a second record.
      expect(sent(1)).toEqual(sent(0));
    });

    it('is told on the card when the driver has closed the picker meanwhile', async () => {
      const said = listenOnIos();
      let refuse: (error: Error) => void = () => undefined;
      startParkingSession.mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
      );
      await parkWithoutPosition();
      swipeTo(CAR);
      save();
      press('Geri');
      expect(screen.queryByText('Arabanız nerede?')).toBeNull();
      expect(screen.getByText('Park oturumu başlatılıyor…')).toBeOnTheScreen();

      await act(async () => refuse(toParkioError(503, undefined)));

      expect(await screen.findByText('Park kaydedilemedi. Tekrar deneyin.')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Haritada işaretle' })).toBeOnTheScreen();
      expect(said().at(-1)).toMatch(/Park kaydedilemedi\. Tekrar deneyin\.$/);
    });

    it('is over with the next "Park ettim", whose failure has words of its own', async () => {
      jest.spyOn(Linking, 'openSettings').mockResolvedValue();
      readPosition.mockResolvedValue({ ok: false, reason: 'approximate' });
      startParkingSession.mockRejectedValueOnce(toParkioError(503, undefined));
      await parkWithoutPosition();
      swipeTo(CAR);
      save();
      expect(await screen.findByRole('alert')).toBeOnTheScreen();
      press('Geri');

      // The exact position is on now, and still none comes.
      press('Ayarları aç');
      readPosition.mockResolvedValue({ ok: false, reason: 'timeout' });
      fireEvent.press(await screen.findByRole('button', { name: 'Park ettim' }));
      expect(await screen.findByText('Konum zaman aşımına uğradı')).toBeOnTheScreen();
      expect(screen.queryByText('Park kaydedilemedi. Tekrar deneyin.')).not.toBeOnTheScreen();
    });
  });

  it('sends one request for two presses', async () => {
    startParkingSession.mockReturnValue(new Promise(() => undefined));
    await parkWithoutPosition();
    swipeTo(CAR);
    save();
    save();
    await act(async () => undefined);
    expect(startParkingSession).toHaveBeenCalledTimes(1);
  });

  it('leads to the record that runs already instead of a second one', async () => {
    const elsewhere = running({ lat: 38.5, lng: 27.3 });
    startParkingSession.mockRejectedValue(new NetworkError());
    const view = await parkWithoutPosition();
    getActiveParkingSession.mockResolvedValue(elsewhere);
    swipeTo(CAR);
    save();

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith('Zaten park edilmiş bir aracınız var.', 'neutral'),
    );
    expect(screen.queryByText('Arabanız nerede?')).toBeNull();
    expect(view.queryClient.getQueryData(parkingKeys.activeSession())).toEqual(elsewhere);
  });

  it('starts anew after that record has ended, not with the failure of before', async () => {
    const view = await parkWithoutPosition();
    swipeTo(CAR);
    save();
    await waitFor(() => expect(screen.queryByText('Arabanız nerede?')).not.toBeOnTheScreen());
    getActiveParkingSession.mockResolvedValue(null);
    act(() => view.queryClient.setQueryData(parkingKeys.activeSession(), null));

    expect(await screen.findByRole('button', { name: 'Park ettim' })).toBeOnTheScreen();
    expect(screen.queryByText('Konum alınamadı')).toBeNull();
  });

  it('opens on the usual first view when the screen does not say where the driver looks', async () => {
    renderWithProviders(<ParkHereStartControl location={location(ALLOWED)} />);
    fireEvent.press(await screen.findByRole('button', { name: 'Park ettim' }));
    fireEvent.press(await screen.findByRole('button', { name: 'Haritada işaretle' }));
    await waitFor(() => expect(mockMap.shown).toEqual(DEFAULT_MAP_CENTER));
  });
});
