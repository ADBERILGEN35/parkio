import type { MediaApi, ParkingApi } from '@parkio/api-client';
import type { Spot } from '@parkio/types';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { placeForShare, rememberPlaceJustLeft } from '@/data/parking/placeJustLeft';
import { API_BASE, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs, withLocale } from '@/test/utils';
import { UploadPage } from './UploadPage';
import { prepareSpotPhoto, UnreadablePhotoError } from './UploadPagePhoto';

vi.mock('./UploadPagePhoto', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./UploadPagePhoto')>()),
  prepareSpotPhoto: vi.fn(),
}));

// No map in jsdom: its pin, and a button for a press on it.
vi.mock('@/components/map/MapPicker', () => ({
  MapPicker: ({ latitude, longitude, onPick }: {
    latitude: number | null;
    longitude: number | null;
    onPick: (lat: number, lng: number) => void;
  }) => (
    <button type="button" data-testid="map" data-pin={`${latitude},${longitude}`} onClick={() => onPick(41.5, 29.5)}>
      map
    </button>
  ),
}));

const NOW = new Date('2026-07-25T22:00:00.000Z');
const MINUTE = 60_000;
const DRAFT_KEY = 'parkio.shareDraft';

let runtime: WebAppRuntime;
let mediaApi: MediaApi;
let parkingApi: ParkingApi;
let askPosition: ReturnType<typeof vi.fn>;
let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  vi.setSystemTime(NOW);
  vi.mocked(prepareSpotPhoto).mockImplementation(async (file: File) => ({ file, width: 1200, height: 900 }));
  user = userEvent.setup();
  runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
  ({ mediaApi, parkingApi } = runtime.sdk);
  server.use(http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])));
  askPosition = vi.fn();
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition: askPosition },
  });
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'geolocation');
  window.sessionStorage.clear();
  runtime.dispose();
});

const remember = () =>
  rememberPlaceJustLeft(runtime.queryClient, { latitude: 38.42370014, longitude: 27.14280041, leftAt: Date.now() });
const PIN = '38.4237,27.1428';
const NAMED = 'Selected location: The spot you just left';

/** Opens the page as the map's offer does; `state` is what the browser's history holds. */
function openShare(state: unknown = { justLeft: true }, { strict = false } = {}) {
  return renderWithProviders(
    <Routes>
      <Route path="/upload" element={<UploadPage />} />
      <Route path="/map" element={<div>Map stub</div>} />
      <Route path="/login" element={<div>Login stub</div>} />
      <Route path="/spots/:spotId" element={<div>Spot stub</div>} />
    </Routes>,
    { initialEntries: [{ pathname: '/upload', state }], runtime, strict },
  );
}

const photo = (name = 'spot.jpg') => new File(['x'], name, { type: 'image/jpeg' });
const choosePhoto = async (name?: string) => {
  await user.upload(await screen.findByLabelText('Spot photo'), photo(name));
  // The photo is reduced first.
  await act(async () => undefined);
};
const next = () => user.click(screen.getByRole('button', { name: 'Continue' }));
const back = () => user.click(screen.getByRole('button', { name: 'Back' }));
const map = () => screen.findByTestId('map');
const signOutByServer = () => act(() => void runtime.authStore.getState().clearSession({ endedElsewhere: true }));

describe('a share that starts with the place just left (question (b))', () => {
  it('has the pin there with its name, and does not ask the browser where the driver is now', async () => {
    remember();
    openShare();
    await choosePhoto();
    await next();

    expect(await map()).toHaveAttribute('data-pin', PIN);
    expect(screen.getByText(NAMED)).toBeInTheDocument();
    expect(screen.getByText('38.423700, 27.142800')).toBeInTheDocument();
    expect(screen.getByLabelText('I adjusted the location manually')).not.toBeChecked();
    expect(askPosition).not.toHaveBeenCalled();
  });

  it('names the pin in Turkish', async () => {
    await withLocale('tr');
    remember();
    openShare();
    await user.upload(await screen.findByLabelText('Park yeri fotoğrafı'), photo());
    await act(async () => undefined);
    await user.click(screen.getByRole('button', { name: 'Devam et' }));

    expect(await screen.findByText('Seçilen konum: Ayrıldığınız park yeri')).toBeInTheDocument();
  });

  it('sends that position, as one that nobody moved by hand', async () => {
    vi.spyOn(mediaApi, 'uploadMedia').mockResolvedValue({
      mediaId: '0b8f6c3a-0000-0000-0000-000000000011',
      status: 'READY',
      contentType: 'image/jpeg',
      fileSize: 1024,
      claimedRegion: null,
    });
    const create = vi
      .spyOn(parkingApi, 'createParkingSpot')
      .mockResolvedValue({ id: '0b8f6c3a-0000-0000-0000-000000000010' } as Spot);
    remember();
    openShare();
    await choosePhoto();
    await next();
    await map();
    await next();
    await user.click(screen.getByText('Sedan'));
    await user.selectOptions(screen.getByLabelText('Kind of place'), 'STREET_PARKING');
    await user.click(screen.getByText('Looks legal'));
    await next();
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]![0]).toMatchObject({
      latitude: 38.4237,
      longitude: 27.1428,
      manualLocationEdited: false,
      addressText: undefined,
    });
  });

  it.each([
    ['a press on the map', '41.5,29.5', async () => user.click(await map())],
    [
      'a search',
      '38.46,27.1',
      async () => {
        await user.type(screen.getByLabelText('Search location'), 'vali');
        await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));
      },
    ],
    [
      'typed coordinates',
      '38.5,27.1428',
      async () => {
        await user.click(screen.getByText('Advanced coordinates'));
        fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '38.5' } });
      },
    ],
  ] as const)('is a share like any other once the driver has moved the pin with %s', async (_way, pin, move) => {
    server.use(
      http.get(`${API_BASE}/geocoding/search`, () =>
        HttpResponse.json({
          results: [
            {
              id: '11',
              displayName: 'Vali Nevzat Ayaz Lisesi, Karşıyaka, İzmir',
              primary: 'Vali Nevzat Ayaz Lisesi',
              secondary: 'Karşıyaka, İzmir',
              lat: 38.46,
              lng: 27.1,
            },
          ],
        }),
      ),
    );
    remember();
    openShare();
    await choosePhoto();
    await next();
    await map();
    await move();

    expect(await map()).toHaveAttribute('data-pin', pin);
    expect(screen.queryByText(NAMED)).not.toBeInTheDocument();
    expect(screen.getByLabelText('I adjusted the location manually')).toBeChecked();

    // The driver's own pin stays, however long the next photo takes.
    vi.setSystemTime(NOW.getTime() + 60 * MINUTE);
    await back();
    await choosePhoto('second.jpg');
    await next();
    expect(await map()).toHaveAttribute('data-pin', pin);
  });

  it.each([false, true])('is left without a question while the driver has entered nothing (StrictMode: %s)', async (strict) => {
    remember();
    const { router } = openShare(undefined, { strict });
    await screen.findByLabelText('Spot photo');
    await act(() => router.navigate('/map'));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Map stub')).toBeInTheDocument();
    // The map still offers it.
    expect(placeForShare(runtime.queryClient)).not.toBeNull();
  });

  it('asks before the driver leaves something entered behind', async () => {
    remember();
    const { router } = openShare();
    await choosePhoto();
    await act(() => router.navigate('/map'));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('starts empty on the ordinary way to the page, and the map keeps its offer', async () => {
    remember();
    openShare(null);
    await choosePhoto();
    await next();

    expect(await map()).toHaveAttribute('data-pin', 'null,null');
    expect(screen.getByText('Not set yet')).toBeInTheDocument();
    expect(askPosition).toHaveBeenCalledTimes(1);
    expect(placeForShare(runtime.queryClient)).not.toBeNull();
  });

  it('starts empty after a reload, which only finds in the history that it was the offer', async () => {
    openShare();
    await choosePhoto();
    await next();

    expect(await map()).toHaveAttribute('data-pin', 'null,null');
    expect(askPosition).toHaveBeenCalledTimes(1);
  });

  it('takes the offer from the map with a photo, not with one that cannot be used', async () => {
    remember();
    openShare();
    vi.mocked(prepareSpotPhoto).mockRejectedValueOnce(new UnreadablePhotoError());
    await choosePhoto('broken.jpg');
    await screen.findByRole('alert');
    expect(placeForShare(runtime.queryClient)).not.toBeNull();
    vi.mocked(prepareSpotPhoto).mockImplementationOnce(async (file: File) => ({ file, width: 300, height: 200 }));
    await choosePhoto('small.jpg');
    await screen.findByRole('alert');
    expect(placeForShare(runtime.queryClient)).not.toBeNull();

    await choosePhoto();
    await waitFor(() => expect(placeForShare(runtime.queryClient)).toBeNull());
  });

  it('drops the pin when the photo comes half an hour later: it can show another place', async () => {
    remember();
    openShare();
    await screen.findByLabelText('Spot photo');
    vi.setSystemTime(NOW.getTime() + 30 * MINUTE);
    await choosePhoto();
    await next();

    expect(await map()).toHaveAttribute('data-pin', 'null,null');
    expect(screen.queryByText(NAMED)).not.toBeInTheDocument();
    expect(screen.getByText('Not set yet')).toBeInTheDocument();
    expect(askPosition).toHaveBeenCalledTimes(1);
  });

  it('keeps the pin with a photo that comes just before that', async () => {
    remember();
    openShare();
    await screen.findByLabelText('Spot photo');
    vi.setSystemTime(NOW.getTime() + 30 * MINUTE - 1_000);
    await choosePhoto();
    await next();

    expect(await map()).toHaveAttribute('data-pin', PIN);
  });

  describe('and a session that ends', () => {
    const RESTORED = /^The details you entered before your session ended are still here\./;
    const keep = (draft: object) =>
      window.sessionStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ owner: runtime.authStore.getState().user!.id, draft }),
      );

    it('moves the pin of kept details here, and keeps what the driver had typed', async () => {
      keep({
        values: { latitude: 41.01, longitude: 29.02, addressText: 'Gate 4', description: 'Near the gate', manualLocationEdited: true },
        locationLabel: 'Kadıköy, İstanbul',
        autoAddress: 'Moda Caddesi, Kadıköy, İstanbul',
        place: [41.01, 29.02],
      });
      remember();
      openShare();
      expect(await screen.findByText(RESTORED)).toBeInTheDocument();
      await choosePhoto();
      await next();

      expect(await map()).toHaveAttribute('data-pin', PIN);
      expect(screen.getByText(NAMED)).toBeInTheDocument();
      expect(screen.getByLabelText('I adjusted the location manually')).not.toBeChecked();
      expect(screen.getByLabelText('Address (optional)')).toHaveValue('Gate 4');
    });

    it('drops the address that a search had filled in for the pin of then', async () => {
      const address = 'Moda Caddesi, Kadıköy, İstanbul';
      keep({ values: { latitude: 41.01, longitude: 29.02, addressText: address }, autoAddress: address, place: [41.01, 29.02] });
      remember();
      openShare();
      await choosePhoto();
      await next();

      expect(await map()).toHaveAttribute('data-pin', PIN);
      expect(screen.getByLabelText('Address (optional)')).toHaveValue('');
    });

    it('is there again after the driver has signed in, with the time that its photo has', async () => {
      remember();
      const { router } = openShare();
      await choosePhoto();
      await next();
      fireEvent.change(screen.getByLabelText('Address (optional)'), { target: { value: 'Gate 4' } });
      signOutByServer();
      await act(async () => void (await router.navigate('/login')));

      act(() => void signInAs(runtime, ['USER']));
      await act(async () => void (await router.navigate('/upload')));
      await screen.findByText(RESTORED);
      await choosePhoto();
      await next();
      expect(await map()).toHaveAttribute('data-pin', PIN);
      expect(screen.getByText(NAMED)).toBeInTheDocument();

      vi.setSystemTime(NOW.getTime() + 30 * MINUTE);
      await back();
      await choosePhoto('later.jpg');
      await next();
      expect(await map()).toHaveAttribute('data-pin', 'null,null');
      expect(screen.getByLabelText('Address (optional)')).toHaveValue('Gate 4');
    });
  });

  it('keeps the position out of the address, the history and the storage of the browser', async () => {
    remember();
    const { router } = openShare();
    await choosePhoto();
    await next();
    await map();

    const { location } = router.state;
    expect(`${location.pathname}${location.search}${location.hash}`).toBe('/upload');
    expect(location.state).toEqual({ justLeft: true });
    const stored = [window.localStorage, window.sessionStorage].flatMap((storage) => Object.entries(storage));
    expect(JSON.stringify([stored, window.history.state, window.location.href])).not.toMatch(/38\.4237|27\.1428/);
  });
});
