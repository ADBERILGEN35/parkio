import type { GeocodeResult, Spot, UploadMediaResponse } from '@parkio/types';
import {
  CancellationError,
  ParkioApiError,
  TimeoutError,
  type MediaApi,
  type ParkingApi,
  type UploadMediaOptions,
} from '@parkio/api-client';
import { http, HttpResponse } from 'msw';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import {
  createTestAppRuntime,
  renderWithProviders,
  resetAuth,
  signInAs,
  withLocale,
} from '@/test/utils';
import { showError, showSuccess } from '@/lib/toast';
import { UploadPage } from './UploadPage';
import { prepareSpotPhoto, UnreadablePhotoError } from './UploadPagePhoto';

// jsdom cannot decode images: by default the "reduced" photo is the chosen file itself.
vi.mock('@/lib/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/toast')>()),
  showError: vi.fn(),
  showSuccess: vi.fn(),
}));

vi.mock('./UploadPagePhoto', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./UploadPagePhoto')>()),
  prepareSpotPhoto: vi.fn(async (file: File) => ({ file, width: 1200, height: 900 })),
}));

let runtime: WebAppRuntime;
let mediaApi: MediaApi;
let parkingApi: ParkingApi;

const picker = vi.hoisted(() => ({ fails: false }));

// Leaflet can't render in jsdom; stub the picker with a button that simulates a
// map click setting the location. `picker.fails` makes the map fail (a failed file load ends in
// the same boundary: lazyMaps.test).
vi.mock('@/components/map/MapPicker', () => ({
  MapPicker: (props: Parameters<typeof StubPicker>[0]) => {
    if (picker.fails) throw new Error('WebGL context lost');
    return <StubPicker {...props} />;
  },
}));

function StubPicker({
  onPick,
  latitude,
  longitude,
  view,
}: {
  onPick: (lat: number, lng: number) => void;
  latitude: number | null;
  longitude: number | null;
  view?: { lat: number; lng: number; approximate?: boolean } | null;
}) {
  // The real map throws during render for a latitude outside ±90.
  if (latitude !== null && Math.abs(latitude) > 90) throw new Error('Invalid LngLat latitude value');
  return (
    <button
      type="button"
      onClick={() => onPick(41.5, 29.5)}
      data-testid="picker"
      data-pin={`${latitude},${longitude}`}
      data-view={view ? `${view.lat},${view.lng}${view.approximate ? ' (area)' : ''}` : ''}
    >
      stub-pick-location
    </button>
  );
}

/** Backend geocoding endpoint — the browser no longer calls Nominatim directly (ADR-014). */
const GEOCODING_URL = `${API_BASE}/geocoding/search`;

/** Already-mapped GeocodeResult, as the backend now returns it (server-side mapping). */
function geocodeResult(overrides: Partial<GeocodeResult> = {}): GeocodeResult {
  return {
    id: '11',
    displayName: 'Vali Nevzat Ayaz Lisesi, Karşıyaka, İzmir',
    primary: 'Vali Nevzat Ayaz Lisesi',
    secondary: 'Karşıyaka, İzmir',
    lat: 38.46,
    lng: 27.1,
    ...overrides,
  };
}

/** Two "vali" matches used to exercise the typeahead dropdown. */
const valiItems: GeocodeResult[] = [
  geocodeResult(),
  geocodeResult({
    id: '12',
    primary: 'Vali Konağı Caddesi',
    secondary: 'Konak, İzmir',
    displayName: 'Vali Konağı Caddesi, Konak, İzmir',
    lat: 38.41,
    lng: 27.13,
  }),
];

const SPOT_ID = '0b8f6c3a-0000-0000-0000-000000000010';

const createdSpot: Spot = {
  id: SPOT_ID,
  mediaId: '0b8f6c3a-0000-0000-0000-000000000011',
  ownerUserId: '0b8f6c3a-0000-0000-0000-000000000012',
  latitude: 41.01,
  longitude: 29.02,
  addressText: null,
  description: null,
  manualLocationEdited: true,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  confidenceScore: 0,
  verificationCount: 0,
  filledReportCount: 0,
  expiresAt: '2026-06-11T12:00:00Z',
  createdAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
};

/** The photo's upload, as the media service answers it; the web flow claims no region. */
function uploadedMedia(): UploadMediaResponse {
  return {
    mediaId: createdSpot.mediaId,
    status: 'READY',
    contentType: 'image/jpeg',
    fileSize: 1024,
    claimedRegion: null,
  };
}

function renderUpload({ strict = false }: { strict?: boolean } = {}) {
  return renderWithProviders(
    <Routes>
      <Route path="/upload" element={<UploadPage />} />
      <Route path="/spots/:spotId" element={<div>Spot detail</div>} />
      <Route path="/map" element={<div>Map stub</div>} />
      <Route path="/my-spots" element={<div>My spots stub</div>} />
      <Route path="/login" element={<div>Login stub</div>} />
    </Routes>,
    { initialEntries: ['/upload'], runtime, strict },
  );
}

function imageFile(name = 'spot.jpg', type = 'image/jpeg', size = 1024) {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

type User = ReturnType<typeof userEvent.setup>;

const clickNext = (user: User) => user.click(screen.getByRole('button', { name: 'Continue' }));
const clickBack = (user: User) => user.click(screen.getByRole('button', { name: 'Back' }));

/** Step 1 → Step 2: choose a valid photo and advance to Location. */
async function completePhotoStep(user: User, file = imageFile()) {
  await user.upload(screen.getByLabelText('Spot photo'), file);
  expect(screen.getByAltText('Selected spot preview')).toBeInTheDocument();
  await clickNext(user);
}

/** Step 2 → Step 3: fill coordinates (via the advanced disclosure) and advance. */
async function completeLocationStep(user: User) {
  // Latitude/Longitude live behind the "Advanced coordinates" disclosure.
  await user.click(screen.getByText('Advanced coordinates'));
  await user.type(screen.getByLabelText('Latitude'), '41.01');
  await user.type(screen.getByLabelText('Longitude'), '29.02');
  await clickNext(user);
}

/** Step 3 → Step 4: choose vehicle/context/legal and advance to Review. */
async function completeDetailsStep(user: User) {
  await user.click(screen.getByText('Sedan'));
  await user.selectOptions(screen.getByLabelText('Parking context'), 'STREET_PARKING');
  await user.click(screen.getByText('Looks legal'));
  await clickNext(user);
}

/** Drives Photo → Location → Details → Review, stopping on the Review step. */
async function advanceToReview(user: User) {
  await completePhotoStep(user);
  await completeLocationStep(user);
  await completeDetailsStep(user);
}

describe('UploadPage', () => {
  beforeEach(() => {
    vi.mocked(showError).mockClear();
    runtime = createTestAppRuntime();
    mediaApi = runtime.sdk.mediaApi;
    parkingApi = runtime.sdk.parkingApi;
    vi.spyOn(mediaApi, 'uploadMedia');
    vi.spyOn(parkingApi, 'createParkingSpot');
    resetAuth(runtime);
    signInAs(runtime, ['USER']);
    server.use(http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])));
  });

  afterEach(() => {
    picker.fails = false;
    runtime.dispose();
  });

  it('rejects a file that exceeds the 10MB limit', async () => {
    renderUpload();
    const user = userEvent.setup();

    await user.upload(
      screen.getByLabelText('Spot photo'),
      imageFile('big.jpg', 'image/jpeg', 11 * 1024 * 1024),
    );

    expect(await screen.findByText('Photo must be at most 10MB')).toBeInTheDocument();
  });

  it('rejects a non-image file type', async () => {
    renderUpload();
    // applyAccept: false bypasses the input's accept filter so the Zod type check runs.
    const user = userEvent.setup({ applyAccept: false });

    await user.upload(screen.getByLabelText('Spot photo'), imageFile('doc.pdf', 'application/pdf'));

    expect(await screen.findByText('Only JPEG and PNG images are allowed')).toBeInTheDocument();
  });

  it('offers only JPEG and PNG and refuses a WebP photo before any upload request', async () => {
    renderUpload();
    // applyAccept: false bypasses the input's accept filter, as a drag-and-drop would.
    const user = userEvent.setup({ applyAccept: false });

    expect(screen.getByLabelText('Spot photo')).toHaveAttribute('accept', 'image/jpeg,image/png');
    await user.upload(screen.getByLabelText('Spot photo'), imageFile('photo.webp', 'image/webp'));

    const refusal = await screen.findByText('Only JPEG and PNG images are allowed');
    expect(refusal).toHaveAttribute('role', 'alert');
    await clickNext(user);
    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
    // "Continue" does not go on, and the reason takes the focus.
    await vi.waitFor(() => expect(refusal).toHaveFocus());
    expect(mediaApi.uploadMedia).not.toHaveBeenCalled();
  });

  it('shows the WebP refusal in Turkish too', async () => {
    // The shared test setup switches back to English after each test.
    await withLocale('tr');
    renderUpload();
    const user = userEvent.setup({ applyAccept: false });

    await user.upload(
      screen.getByLabelText('Park yeri fotoğrafı'),
      imageFile('photo.webp', 'image/webp'),
    );

    expect(
      await screen.findByText('Yalnızca JPEG ve PNG görselleri yüklenebilir'),
    ).toBeInTheDocument();
  });

  it('goes on with the photo that takes the place of the drop zone and says that it is ready, and back', async () => {
    renderUpload();
    const user = userEvent.setup();
    const dropZone = () => screen.getByRole('button', { name: /^Drag & drop a photo/ });
    dropZone().focus();
    // As the browser's file window leaves it: the focus still on the drop zone.
    fireEvent.change(screen.getByLabelText('Spot photo'), { target: { files: [imageFile()] } });

    const ready = await screen.findByText('Ready to upload');
    expect(ready.closest('[role="status"]')).toHaveTextContent('Ready to upload');
    expect(screen.queryByRole('button', { name: /^Drag & drop a photo/ })).not.toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Remove' })).toHaveFocus());

    await user.keyboard('{Enter}');
    await vi.waitFor(() => expect(dropZone()).toHaveFocus());
  });

  it('requires a photo before advancing past the first step, and says so', async () => {
    renderUpload();
    const user = userEvent.setup();

    await clickNext(user);

    const message = await screen.findByText('Choose a photo to upload');
    // Still on the Photo step — navigation was blocked.
    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
    // The reason is announced and takes the focus, as the location step's does.
    expect(message).toHaveAttribute('role', 'alert');
    await vi.waitFor(() => expect(message).toHaveFocus());
  });

  it('moves focus to the new step and ignores the second click of a double click on the summary', async () => {
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    expect(screen.getByRole('heading', { name: '2. Location' })).toBeInTheDocument();
    await completeLocationStep(user);
    await completeDetailsStep(user);

    // The click that arrived on the Review step is the tail of a double click.
    fireEvent.click(screen.getByRole('button', { name: 'Upload & create spot' }), { detail: 2 });
    expect(mediaApi.uploadMedia).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: '4. Review' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('moves forward and backward through the wizard steps', async () => {
    renderUpload();
    const user = userEvent.setup();

    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();

    await completePhotoStep(user);
    expect(screen.getByRole('heading', { name: '2. Location' })).toBeInTheDocument();

    await completeLocationStep(user);
    expect(screen.getByRole('heading', { name: '3. Details' })).toBeInTheDocument();

    await clickBack(user);
    expect(screen.getByRole('heading', { name: '2. Location' })).toBeInTheDocument();

    await clickBack(user);
    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
  });

  it('blocks advancing from Details until required fields are valid', async () => {
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await completeLocationStep(user);

    // No vehicle type / context / legal status chosen yet.
    await clickNext(user);

    expect(await screen.findByText('Select at least one vehicle type')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '3. Details' })).toBeInTheDocument();
  });

  describe('what a screen reader and the keyboard get (E2E-WE-22)', () => {
    it('names the drop zone by the words on it (WCAG 2.5.3)', () => {
      renderUpload();
      const zone = screen.getByRole('button', { name: /^Drag & drop a photo, or click to select/ });
      expect(zone).toHaveAccessibleName(/JPEG or PNG · up to 10 MB$/);
    });

    it('describes each step heading, which takes the focus, with its place in the four steps', async () => {
      renderUpload();
      const user = userEvent.setup();

      await completePhotoStep(user);
      const heading = screen.getByRole('heading', { level: 1, name: 'Location' });
      expect(heading).toHaveFocus();
      expect(heading).toHaveAccessibleDescription('Step 2 of 4');
      await completeLocationStep(user);
      expect(screen.getByRole('heading', { level: 1, name: 'Details' })).toHaveAccessibleDescription('Step 3 of 4');
    });

    it('names the option groups and ties each refused field to its message', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      await completeLocationStep(user);

      const vehicles = screen.getByRole('group', { name: 'Suitable vehicle types' });
      const legal = screen.getByRole('radiogroup', { name: 'Legal status' });
      expect(within(vehicles).getAllByRole('checkbox')).toHaveLength(6);
      expect(within(legal).getAllByRole('radio')).toHaveLength(3);
      expect(legal).toHaveAccessibleDescription('Spots marked illegal or risky cannot be shared.');
      expect(legal).not.toHaveAttribute('aria-invalid');

      await clickNext(user);

      const vehicleError = await screen.findByText('Select at least one vehicle type');
      expect(vehicleError).toHaveAttribute('role', 'alert');
      const sedan = within(vehicles).getByRole('checkbox', { name: 'Sedan' });
      expect(sedan).toHaveAttribute('aria-invalid', 'true');
      expect(sedan).toHaveAccessibleDescription('Select at least one vehicle type');
      const context = screen.getByRole('combobox', { name: 'Parking context' });
      expect(context).toHaveAttribute('aria-invalid', 'true');
      expect(context).toHaveAccessibleDescription('Parking context is required');
      expect(legal).toHaveAttribute('aria-invalid', 'true');
      expect(legal).toHaveAccessibleDescription(
        'Spots marked illegal or risky cannot be shared. Legal status is required',
      );
    });

    it('moves the focus to the first refused field of the details, in the order of the page', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      await completeLocationStep(user);

      await clickNext(user);
      const vehicles = screen.getByRole('group', { name: 'Suitable vehicle types' });
      await vi.waitFor(() => expect(within(vehicles).getAllByRole('checkbox')[0]).toHaveFocus());

      await user.click(screen.getByText('Sedan'));
      await clickNext(user);
      await vi.waitFor(() => expect(screen.getByRole('combobox', { name: 'Parking context' })).toHaveFocus());

      await user.selectOptions(screen.getByRole('combobox', { name: 'Parking context' }), 'STREET_PARKING');
      await clickNext(user);
      await vi.waitFor(() => expect(screen.getAllByRole('radio')[0]).toHaveFocus());

      // The first field of the step is refused last here: the order of the page decides.
      await user.click(screen.getByText('Looks legal'));
      fireEvent.change(screen.getByRole('textbox', { name: 'Description (optional)' }), {
        target: { value: 'a'.repeat(1001) },
      });
      await clickNext(user);
      await vi.waitFor(() =>
        expect(screen.getByRole('textbox', { name: 'Description (optional)' })).toHaveFocus(),
      );
      expect(screen.getByRole('heading', { name: '3. Details' })).toBeInTheDocument();
    });

    it('drops a message as soon as its field is right, not on the next "Continue"', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      await completeLocationStep(user);
      await clickNext(user);
      await screen.findByText('Select at least one vehicle type');

      await user.click(screen.getByText('Sedan'));
      await waitFor(() => expect(screen.queryByText('Select at least one vehicle type')).not.toBeInTheDocument());
      expect(screen.getByRole('checkbox', { name: 'Sedan' })).not.toHaveAttribute('aria-invalid');
      // The other two are still missing, and still said.
      expect(screen.getByText('Parking context is required')).toBeInTheDocument();

      await user.selectOptions(screen.getByRole('combobox', { name: 'Parking context' }), 'STREET_PARKING');
      await waitFor(() => expect(screen.queryByText('Parking context is required')).not.toBeInTheDocument());
      await user.click(screen.getByText('Looks legal'));
      await waitFor(() => expect(screen.queryByText('Legal status is required')).not.toBeInTheDocument());
      expect(screen.getByRole('radiogroup', { name: 'Legal status' })).not.toHaveAttribute('aria-invalid');
    });

    it('opens the coordinate fields and focuses the wrong one, instead of asking for a location', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      const summary = screen.getByText('Advanced coordinates');
      await user.click(summary);
      await user.type(screen.getByLabelText('Latitude'), '41.01');
      await user.type(screen.getByLabelText('Longitude'), '290');
      await user.click(summary);
      const panel = summary.closest('details')!;
      expect(panel.open).toBe(false);

      await clickNext(user);

      const longitude = screen.getByRole('textbox', { name: /^Longitude/ });
      await vi.waitFor(() => expect(longitude).toHaveFocus());
      expect(panel.open).toBe(true);
      expect(longitude).toHaveAccessibleDescription('Longitude must be between -180 and 180');
      expect(screen.queryByText(/Choose the location: search/)).not.toBeInTheDocument();

      // Right again: the message goes while the user types.
      await user.clear(longitude);
      await user.type(longitude, '29.02');
      await waitFor(() => expect(screen.queryByText(/Longitude must be between/)).not.toBeInTheDocument());
    });

    it('focuses the address when only the address is refused', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      await user.click(screen.getByRole('button', { name: 'stub-pick-location' }));
      const address = screen.getByRole('textbox', { name: /^Address/ });
      fireEvent.change(address, { target: { value: 'a'.repeat(513) } });

      await clickNext(user);

      await vi.waitFor(() => expect(address).toHaveFocus());
      expect(address).toHaveAttribute('aria-invalid', 'true');
      expect(address).toHaveAccessibleDescription('Address must be at most 512 characters 513 / 512 characters');
      expect(screen.getByRole('heading', { name: '2. Location' })).toBeInTheDocument();
    });
  });

  describe('a session that ends while sharing (E2E-WC-41, D-P19)', () => {
    const DRAFT_KEY = 'parkio.shareDraft';
    const RESTORED =
      'The details you entered before your session ended are still here. Only the photo needs to be chosen again.';
    const signInOther = () =>
      runtime.authStore.getState().setSession('test-access-token', {
        id: '6f9619ff-8b86-4d01-b42d-00cf4fc96400',
        email: 'other@parkio.dev',
        status: 'ACTIVE',
        roles: ['USER'],
      });

    beforeEach(() => {
      window.sessionStorage.clear();
    });
    afterEach(() => {
      window.sessionStorage.clear();
    });

    /** What the wizard keeps of the form that `advanceToReview` fills in, plus two texts. */
    const KEPT = {
      values: {
        latitude: '41.01',
        longitude: '29.02',
        addressText: 'Gate 4',
        description: 'Near the gate',
        manualLocationEdited: true,
        suitableVehicleTypes: ['SEDAN'],
        parkingContext: 'STREET_PARKING',
        legalStatus: 'LEGAL',
        violationReasons: [],
      },
      locationLabel: null,
      autoAddress: null,
      place: null,
    };
    const keptBy = (owner: string) => JSON.stringify({ owner, draft: KEPT });
    const me = () => runtime.authStore.getState().user!.id;

    it('keeps the details, and nothing of the photo, when the server ends the session under the create', async () => {
      const owner = me();
      vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
      server.use(
        http.post(`${API_BASE}/parking/spots`, () =>
          HttpResponse.json(apiErrorBody('UNAUTHORIZED', 'Unauthorized'), { status: 401 }),
        ),
        http.post(`${API_BASE}/auth/refresh-token`, () =>
          HttpResponse.json(apiErrorBody('INVALID_REFRESH_TOKEN', 'Refused'), { status: 401 }),
        ),
      );
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      fireEvent.change(screen.getByLabelText('Address (optional)'), { target: { value: 'Gate 4' } });
      await completeLocationStep(user);
      fireEvent.change(screen.getByLabelText('Description (optional)'), { target: { value: 'Near the gate' } });
      await completeDetailsStep(user);

      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

      await waitFor(() => expect(runtime.authStore.getState().user).toBeNull());
      // The sign-in page says that the session ended; no toast blames the details.
      expect(runtime.authStore.getState().sessionEndedElsewhere).toBe(true);
      expect(showError).not.toHaveBeenCalled();
      // The whole of what is stored: no photo, no name of its file, no id of the uploaded one.
      expect(JSON.parse(window.sessionStorage.getItem(DRAFT_KEY)!)).toEqual({ owner, draft: KEPT });
      expect(window.sessionStorage).toHaveLength(1);
    });

    it('gives them back to the same account, asks for the photo again, and leaves no copy behind', async () => {
      window.sessionStorage.setItem(DRAFT_KEY, keptBy(me()));
      vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
      vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
      renderUpload();
      const user = userEvent.setup();

      expect(await screen.findByText(RESTORED)).toHaveAttribute('role', 'status');
      expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
      await clickNext(user);
      expect(await screen.findByText('Choose a photo to upload')).toBeInTheDocument();
      await completePhotoStep(user);
      expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
      expect(screen.getByText('41.010000, 29.020000')).toBeInTheDocument();
      await clickNext(user);
      expect(screen.getByRole('checkbox', { name: 'Sedan' })).toBeChecked();
      await clickNext(user);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

      await screen.findByRole('heading', { name: 'Spot created' });
      expect(vi.mocked(parkingApi.createParkingSpot).mock.lastCall![0]).toMatchObject({
        ...KEPT.values,
        latitude: 41.01,
        longitude: 29.02,
        violationReasons: undefined,
      });
    });

    it('never shows them to another account, and forgets them when one signs in', async () => {
      const owner = me();
      const { router } = renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      fireEvent.change(screen.getByLabelText('Address (optional)'), { target: { value: 'Gate 4' } });
      act(() => void runtime.authStore.getState().clearSession({ endedElsewhere: true }));
      await act(async () => void (await router.navigate('/login')));
      expect(screen.getByText('Login stub')).toBeInTheDocument();
      expect(window.sessionStorage.getItem(DRAFT_KEY)).toContain(owner);

      act(signInOther);
      expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
      await act(async () => void (await router.navigate('/upload')));
      expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
      await completePhotoStep(user);
      expect(screen.getByLabelText('Address (optional)')).toHaveValue('');
    });

    it("does not read another account's details even where they were left in the storage", async () => {
      window.sessionStorage.setItem(DRAFT_KEY, keptBy('another-account'));
      renderUpload();

      expect(await screen.findByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
      expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
      expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it.each([
      ['the user signs out', {}],
      ['another account takes over this browser', { forAnotherAccount: true }],
    ])('keeps nothing when %s', async (_case, how) => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      await user.type(screen.getByLabelText('Address (optional)'), 'Gate 4');

      act(() => void runtime.authStore.getState().clearSession(how));

      expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it('keeps nothing when only a photo was chosen and the location was left empty', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      expect(screen.getByRole('heading', { name: '2. Location' })).toBeInTheDocument();

      act(() => void runtime.authStore.getState().clearSession({ endedElsewhere: true }));

      expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it('keeps nothing of a form nobody filled in, or of a spot that was created', async () => {
      renderUpload();
      act(() => void runtime.authStore.getState().clearSession({ endedElsewhere: true }));
      expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();

      act(() => void signInAs(runtime, ['USER']));
      vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
      vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
      const user = userEvent.setup();
      await advanceToReview(user);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      await screen.findByRole('heading', { name: 'Spot created' });
      act(() => void runtime.authStore.getState().clearSession({ endedElsewhere: true }));
      expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it('keeps the place a pin stands for, so moving the pin still clears the address the search filled', async () => {
      server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })));
      // StrictMode, as the dev app: its second run of each effect must not lose the details.
      const { router } = renderUpload({ strict: true });
      const user = userEvent.setup();
      await completePhotoStep(user);
      await user.type(screen.getByLabelText('Search location'), 'vali');
      await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));
      act(() => void runtime.authStore.getState().clearSession({ renewalRefused: true }));
      await act(async () => void (await router.navigate('/login')));

      act(() => void signInAs(runtime, ['USER']));
      await act(async () => void (await router.navigate('/upload')));
      await screen.findByText(RESTORED);
      await completePhotoStep(user);
      expect(screen.getByText(/Selected location: Karşıyaka, İzmir/)).toBeInTheDocument();
      expect(screen.getByLabelText('Address (optional)')).toHaveValue('Vali Nevzat Ayaz Lisesi, Karşıyaka, İzmir');
      await user.click(screen.getByRole('button', { name: 'stub-pick-location' }));
      expect(screen.getByLabelText('Address (optional)')).toHaveValue('');
    });

    it('starts empty where a stored field is not what the form knows, and keeps the others', async () => {
      window.sessionStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({
          owner: runtime.authStore.getState().user!.id,
          draft: { values: { addressText: 'Gate 4', suitableVehicleTypes: ['HOVERCRAFT'], latitude: { a: 1 } }, place: 'x' },
        }),
      );
      renderUpload();
      const user = userEvent.setup();
      await screen.findByText(RESTORED);
      await completePhotoStep(user);

      expect(screen.getByLabelText('Address (optional)')).toHaveValue('Gate 4');
      expect(screen.getByText('Not set yet')).toBeInTheDocument();
    });
  });

  describe('the browser position on the Location step (E2E-WC-05)', () => {
    type Request = {
      found: (accuracy: number, latitude?: number, longitude?: number) => void;
      refused: (code: number) => void;
    };
    let requests: Request[];

    beforeEach(() => {
      requests = [];
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          getCurrentPosition: (success: PositionCallback, failure: PositionErrorCallback) => {
            requests.push({
              found: (accuracy, latitude = 38.4192, longitude = 27.1287) =>
                act(() => success({ coords: { latitude, longitude, accuracy } } as GeolocationPosition)),
              refused: (code) =>
                act(() =>
                  failure({ code, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError),
                ),
            });
          },
        },
      });
    });
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'geolocation');
    });

    const locateButton = () => screen.getByRole('button', { name: 'Use my location' });
    const locatedStatus = () => locateButton().parentElement!.querySelector('[role="status"]');
    const map = () => screen.getByTestId('picker');

    it('asks for the position once on the step, and only shows the map there: the pin is for the user to set', async () => {
      renderUpload();
      const user = userEvent.setup();
      expect(requests).toHaveLength(0);
      await completePhotoStep(user);

      expect(requests).toHaveLength(1);
      await act(async () => requests[0]!.found(20));

      await waitFor(() => expect(map()).toHaveAttribute('data-view', '38.4192,27.1287'));
      expect(map()).toHaveAttribute('data-pin', 'null,null');
      expect(screen.getByText('Not set yet')).toBeInTheDocument();
      expect(locatedStatus()).toBeEmptyDOMElement();

      await clickBack(user);
      await clickNext(user);
      expect(requests).toHaveLength(1);
      expect(map()).toHaveAttribute('data-view', '38.4192,27.1287');
    });

    it('shows only the area when the step\'s own answer is rough, as a computer without GPS gives it', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);

      await act(async () => requests[0]!.found(8000));

      await waitFor(() => expect(map()).toHaveAttribute('data-view', '38.4192,27.1287 (area)'));
    });

    it('sends a pin put back on the position as not moved by hand', async () => {
      vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
      vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      await user.click(screen.getByRole('button', { name: 'stub-pick-location' }));
      const byHand = screen.getByLabelText('I adjusted the location manually');
      expect(byHand).toBeChecked();

      await user.click(locateButton());
      await act(async () => requests[1]!.found(20));

      await waitFor(() => expect(map()).toHaveAttribute('data-pin', '38.4192,27.1287'));
      expect(byHand).not.toBeChecked();
      await clickNext(user);
      await completeDetailsStep(user);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      await screen.findByRole('heading', { name: 'Spot created' });
      expect(vi.mocked(parkingApi.createParkingSpot).mock.calls[0]![0]).toMatchObject({ manualLocationEdited: false });
    });

    it('stays quiet when the step\'s own question is refused', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);

      await act(async () => requests[0]!.refused(1));

      expect(locatedStatus()).toBeEmptyDOMElement();
      expect(map()).toHaveAttribute('data-view', '');
    });

    it('puts the pin at the position on "Use my location", and says so', async () => {
      vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
      vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);

      await user.click(locateButton());
      expect(locatedStatus()).toHaveTextContent('Locating...');
      await act(async () => requests[1]!.found(20));

      await waitFor(() => expect(map()).toHaveAttribute('data-pin', '38.4192,27.1287'));
      expect(map()).toHaveAttribute('data-view', '38.4192,27.1287');
      expect(screen.getByText('38.419200, 27.128700')).toBeInTheDocument();
      expect(locatedStatus()).toHaveTextContent('The pin is at your location. Click the map to fine-tune it.');

      await clickNext(user);
      await completeDetailsStep(user);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      await screen.findByRole('heading', { name: 'Spot created' });
      // Nothing was moved by hand.
      expect(vi.mocked(parkingApi.createParkingSpot).mock.calls[0]![0]).toMatchObject({
        latitude: 38.4192,
        longitude: 27.1287,
        manualLocationEdited: false,
      });
    });

    it('only shows the area of a position that is too rough for a pin, and asks for a click', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);

      await user.click(locateButton());
      await act(async () => requests[1]!.found(1500));

      await waitFor(() =>
        expect(locatedStatus()).toHaveTextContent('Your location is only approximate. Click the map to mark the exact place.'),
      );
      expect(map()).toHaveAttribute('data-view', '38.4192,27.1287 (area)');
      expect(map()).toHaveAttribute('data-pin', 'null,null');
    });

    it('says why there is no position after a press, and still takes a pin from the map', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);

      await user.click(locateButton());
      await act(async () => requests[1]!.refused(1));
      await waitFor(() =>
        expect(locatedStatus()).toHaveTextContent('Location permission was not granted. You can search manually.'),
      );
      await user.click(locateButton());
      await act(async () => requests[2]!.refused(3));
      await waitFor(() => expect(locatedStatus()).toHaveTextContent('We could not determine your location.'));

      await user.click(screen.getByRole('button', { name: 'stub-pick-location' }));
      expect(locatedStatus()).toBeEmptyDOMElement();
      expect(map()).toHaveAttribute('data-pin', '41.5,29.5');
    });

    it('says so where the browser has no location service', async () => {
      Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined });
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);

      await user.click(locateButton());

      await waitFor(() => expect(locatedStatus()).toHaveTextContent(/not available in this browser/));
    });

    it('drops an answer that comes after the user chose a point', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      await user.click(locateButton());
      await user.click(screen.getByRole('button', { name: 'stub-pick-location' }));

      await act(async () => {
        requests[0]!.found(20);
        requests[1]!.found(20);
      });

      expect(map()).toHaveAttribute('data-pin', '41.5,29.5');
      expect(map()).toHaveAttribute('data-view', '');
      expect(locatedStatus()).toBeEmptyDOMElement();
    });

    it('drops an answer that comes after the user left the step, so a pin never moves unseen', async () => {
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      await user.click(screen.getByRole('button', { name: 'stub-pick-location' }));
      await user.click(locateButton());
      await clickNext(user);
      expect(screen.getByRole('heading', { name: '3. Details' })).toBeInTheDocument();

      await act(async () => requests[1]!.found(20));
      await clickBack(user);

      expect(map()).toHaveAttribute('data-pin', '41.5,29.5');
    });

    it('replaces a searched place and the address it filled', async () => {
      server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })));
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      await user.type(screen.getByLabelText('Search location'), 'vali');
      await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));
      // A chosen place is shown close up too.
      expect(map()).toHaveAttribute('data-view', '38.46,27.1');

      await user.click(locateButton());
      await act(async () => requests[1]!.found(20));

      await waitFor(() => expect(map()).toHaveAttribute('data-pin', '38.4192,27.1287'));
      expect(screen.getByLabelText('Address (optional)')).toHaveValue('');
      expect(screen.queryByText(/Selected location/)).not.toBeInTheDocument();
    });
  });

  it('counts the characters of the address and the description, and cuts nothing off (E2E-WC-36)', async () => {
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    const address = screen.getByLabelText('Address (optional)');
    expect(address).toHaveAccessibleDescription('0 / 512 characters');
    await user.type(address, 'Gate 4');
    expect(address).toHaveAccessibleDescription('6 / 512 characters');
    await completeLocationStep(user);

    const description = screen.getByLabelText('Description (optional)');
    expect(description).toHaveAccessibleDescription('0 / 1000 characters');
    // A pasted text over the limit stays whole, and the page says how much is too much.
    fireEvent.change(description, { target: { value: 'a'.repeat(1003) } });
    expect(description).toHaveValue('a'.repeat(1003));
    expect(description).toHaveAccessibleDescription('1003 / 1000 characters');
    // Spaces around the text are not sent, so they do not count.
    fireEvent.change(description, { target: { value: `  ${'a'.repeat(1000)} ` } });
    expect(description).toHaveAccessibleDescription('1000 / 1000 characters');
  });

  it('takes "All vehicles" alone: it clears the sizes, and a size clears it (E2E-WC-36)', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
    renderUpload();
    const user = userEvent.setup();
    await completePhotoStep(user);
    await completeLocationStep(user);

    const box = (name: RegExp) => screen.getByRole('checkbox', { name });
    expect(screen.getByRole('group', { name: 'Suitable vehicle types' })).toHaveAccessibleDescription(
      'Select all that fit. “All vehicles” is chosen on its own.',
    );
    await user.click(box(/^Sedan/));
    await user.click(box(/^SUV/));
    await user.click(box(/^All vehicles/));
    expect(box(/^Sedan/)).not.toBeChecked();
    expect(box(/^SUV/)).not.toBeChecked();
    expect(box(/^All vehicles/)).toBeChecked();

    await user.click(box(/^Van/));
    expect(box(/^All vehicles/)).not.toBeChecked();
    expect(box(/^Van/)).toBeChecked();

    await user.click(box(/^All vehicles/));
    await user.selectOptions(screen.getByLabelText('Parking context'), 'STREET_PARKING');
    await user.click(screen.getByText('Looks legal'));
    await clickNext(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
    await screen.findByRole('heading', { name: 'Spot created' });
    expect(vi.mocked(parkingApi.createParkingSpot).mock.calls[0]![0].suitableVehicleTypes).toEqual(['ANY']);
  });

  // #811: the suitable sizes name the profile vehicle they serve on a second line, so a sharer can
  // match the two lists: a hatchback is the profile's small car, and only "All vehicles" takes a
  // truck. The option names stay short so the two-column grid fits a phone.
  it('names the profile vehicle each suitable size serves (#811)', async () => {
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await completeLocationStep(user);

    const hatchback = screen.getByRole('checkbox', { name: /^Hatchback/ });
    expect(within(hatchback.closest('label')!).getByText('Small car')).toBeInTheDocument();
    const any = screen.getByRole('checkbox', { name: /^All vehicles/ });
    expect(within(any.closest('label')!).getByText('Trucks included')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Sedan' })).toBeInTheDocument();
  });

  it('names the matching profile vehicles in Turkish too (#811)', async () => {
    await withLocale('tr');
    renderUpload();
    const user = userEvent.setup();

    await user.upload(screen.getByLabelText('Park yeri fotoğrafı'), imageFile());
    await user.click(screen.getByRole('button', { name: 'Devam et' }));
    await user.click(screen.getByText('Gelişmiş koordinatlar'));
    await user.type(screen.getByLabelText('Enlem'), '41.01');
    await user.type(screen.getByLabelText('Boylam'), '29.02');
    await user.click(screen.getByRole('button', { name: 'Devam et' }));

    const hatchback = screen.getByRole('checkbox', { name: /^Hatchback/ });
    expect(within(hatchback.closest('label')!).getByText('Küçük araç')).toBeInTheDocument();
    const any = screen.getByRole('checkbox', { name: /^Tüm araçlar/ });
    expect(within(any.closest('label')!).getByText('Kamyonet dahil')).toBeInTheDocument();
  });

  // CodeQL #5/#6 (js/xss-through-dom, the two preview <img> elements): the only thing that
  // reaches `src` is the browser-made object URL, never text from the file, and the file name
  // renders as text. See docs/security/CODEQL-ALERTS-1-5-6-DISPOSITION.md.
  it('builds both photo previews from an object URL and renders a hostile file name as text', async () => {
    const hostileName = '"><img src=x onerror="window.__parkioXssProbe=1">.jpg';
    const objectUrl = 'blob:http://localhost/3f1c2b7e-0000-4000-8000-codeql56';
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const createObjectURL = vi.fn(() => objectUrl);
    URL.createObjectURL = createObjectURL as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    try {
      renderUpload();
      const user = userEvent.setup();
      const file = imageFile(hostileName);

      await user.upload(screen.getByLabelText('Spot photo'), file);
      expect(createObjectURL).toHaveBeenCalledWith(file);
      expect(screen.getByAltText('Selected spot preview').getAttribute('src')).toBe(objectUrl);

      await clickNext(user);
      await completeLocationStep(user);
      await completeDetailsStep(user);
      expect(screen.getByAltText('Spot preview').getAttribute('src')).toBe(objectUrl);

      expect(screen.getByText(hostileName)).toBeInTheDocument();
      expect(document.querySelector('img[src="x"]')).toBeNull();
      expect((window as { __parkioXssProbe?: number }).__parkioXssProbe).toBeUndefined();
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it('keeps the wizard and its photo when the map picker fails, and finishes with typed coordinates (D955-02)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    picker.fails = true;
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    expect(await screen.findByText(/The map could not load\. Search for the place above/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();

    await completeLocationStep(user);
    await completeDetailsStep(user);
    expect(screen.getByRole('heading', { name: '4. Review' })).toBeInTheDocument();
    expect(screen.getByText('41.010000, 29.020000')).toBeInTheDocument();
    expect(screen.getByText('spot.jpg')).toBeInTheDocument();
  });

  it('shows a read-only summary on the Review step', async () => {
    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);

    expect(screen.getByRole('heading', { name: '4. Review' })).toBeInTheDocument();
    expect(screen.getByText('41.010000, 29.020000')).toBeInTheDocument();
    // Vehicle type + legal status surface as summary badges.
    expect(screen.getByText('Street parking')).toBeInTheDocument();
    expect(screen.getByText('spot.jpg')).toBeInTheDocument();
  });

  it('uploads the photo reduced in the browser, not the camera original', async () => {
    const reduced = imageFile('big.jpg', 'image/jpeg', 900 * 1024);
    vi.mocked(prepareSpotPhoto).mockResolvedValueOnce({ file: reduced, width: 2048, height: 1536 });
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user, imageFile('big.jpg', 'image/jpeg', 24 * 1024 * 1024));
    await completeLocationStep(user);
    await completeDetailsStep(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    await screen.findByRole('heading', { name: 'Spot created' });
    expect(vi.mocked(mediaApi.uploadMedia).mock.calls[0]![0]).toBe(reduced);
  });

  it('refuses a photo the browser cannot read before anything is uploaded', async () => {
    vi.mocked(prepareSpotPhoto).mockRejectedValueOnce(new UnreadablePhotoError());
    renderUpload();
    const user = userEvent.setup();

    await user.upload(screen.getByLabelText('Spot photo'), imageFile('broken.jpg'));

    expect(
      await screen.findByText('This photo could not be read. Choose another JPEG or PNG photo.'),
    ).toBeInTheDocument();
    await clickNext(user);
    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
    expect(mediaApi.uploadMedia).not.toHaveBeenCalled();
  });

  it('refuses a photo smaller than 480 px on its shorter side before any upload, and says what to choose', async () => {
    vi.mocked(prepareSpotPhoto).mockImplementationOnce(async (file) => ({ file, width: 1200, height: 479 }));
    renderUpload();
    const user = userEvent.setup();

    await user.upload(screen.getByLabelText('Spot photo'), imageFile('small.jpg'));

    const refusal = await screen.findByText(
      'The photo is too small. Choose a photo whose shorter side is at least 480 pixels.',
    );
    expect(refusal).toHaveAttribute('role', 'alert');
    expect(screen.queryByText('Ready to upload')).not.toBeInTheDocument();
    await clickNext(user);
    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
    await vi.waitFor(() => expect(refusal).toHaveFocus());

    // A photo of exactly 480 px goes on.
    vi.mocked(prepareSpotPhoto).mockImplementationOnce(async (file) => ({ file, width: 480, height: 640 }));
    await completePhotoStep(user, imageFile('large-enough.jpg'));
    expect(screen.getByRole('heading', { name: '2. Location' })).toBeInTheDocument();
    expect(mediaApi.uploadMedia).not.toHaveBeenCalled();
  });

  it('leads back to the photo step, without blaming the details, when the server finds the photo too small', async () => {
    vi.mocked(mediaApi.uploadMedia).mockRejectedValue(
      new ParkioApiError(422, apiErrorBody('IMAGE_TOO_SMALL', 'Image is too small')),
    );
    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    expect(await screen.findByText(/Choose a photo whose shorter side is at least 480 pixels/)).toBeInTheDocument();
    expect(showError).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Choose another photo' }));
    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
  });

  describe('a photo the server no longer has (MEDIA_UNAVAILABLE, D-E1)', () => {
    const gone = () => new ParkioApiError(422, apiErrorBody('MEDIA_UNAVAILABLE', 'Media is unavailable'));
    const mediaIds = () => vi.mocked(parkingApi.createParkingSpot).mock.calls.map(([body]) => body.mediaId);

    it('uploads the kept photo again and creates the spot, without a word about a failure', async () => {
      vi.mocked(mediaApi.uploadMedia)
        .mockResolvedValueOnce(uploadedMedia())
        .mockResolvedValueOnce({ ...uploadedMedia(), mediaId: 'media-again' });
      vi.mocked(parkingApi.createParkingSpot)
        .mockRejectedValueOnce(new ParkioApiError(503, apiErrorBody('SERVICE_UNAVAILABLE', 'Service unavailable')))
        .mockRejectedValueOnce(gone())
        .mockResolvedValueOnce(createdSpot);
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);

      // The first try keeps the uploaded photo; it is gone when the user comes back to try again.
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      await screen.findByText(/Your photo was uploaded successfully and is kept/);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

      expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();
      expect(mediaIds()).toEqual([createdSpot.mediaId, createdSpot.mediaId, 'media-again']);
      const uploads = vi.mocked(mediaApi.uploadMedia).mock.calls;
      expect(uploads).toHaveLength(2);
      expect(uploads[1]![0]).toBe(uploads[0]![0]);
      // A new key: under the old one media-service would replay its answer, the photo that is gone.
      expect(uploads[1]![1]).not.toBe(uploads[0]![1]);
      expect(showError).not.toHaveBeenCalled();
    });

    it('does so once per press; the next press uploads the photo again', async () => {
      vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
      vi.mocked(parkingApi.createParkingSpot).mockRejectedValue(gone());
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);

      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

      expect(await screen.findByText(/The photo is no longer available/)).toBeInTheDocument();
      expect(mediaApi.uploadMedia).toHaveBeenCalledTimes(2);
      expect(parkingApi.createParkingSpot).toHaveBeenCalledTimes(2);
      // The details are fine and the photo is not kept on the server: nothing says otherwise.
      expect(showError).not.toHaveBeenCalled();
      expect(screen.queryByText(/Your photo was uploaded successfully/)).not.toBeInTheDocument();

      vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();
      expect(mediaApi.uploadMedia).toHaveBeenCalledTimes(3);
      expect(new Set(vi.mocked(mediaApi.uploadMedia).mock.calls.map((call) => call[1])).size).toBe(3);
    });

    const signInNextAccount = () =>
      act(async () => {
        resetAuth(runtime);
        await runtime.router.navigate('/login');
        runtime.authStore.getState().setSession('other-access-token', {
          id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
          email: 'other@parkio.dev',
          status: 'ACTIVE',
          roles: ['USER'],
        });
      });

    it('uploads and creates nothing in the name of an account that has signed in by then', async () => {
      vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
      let refuse!: (error: Error) => void;
      vi.mocked(parkingApi.createParkingSpot)
        .mockImplementationOnce(() => new Promise((_resolve, reject) => (refuse = reject)))
        .mockResolvedValue(createdSpot);
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      await waitFor(() => expect(parkingApi.createParkingSpot).toHaveBeenCalledTimes(1));

      await signInNextAccount();
      refuse(gone());
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect.soft(mediaApi.uploadMedia).toHaveBeenCalledTimes(1);
      expect.soft(parkingApi.createParkingSpot).toHaveBeenCalledTimes(1);
      expect.soft(showError).not.toHaveBeenCalled();
    });

    it.each(['created', 'refused'])('does not tell an account that has signed in by then that the spot was %s', async (answer) => {
      vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
      let settle!: () => void;
      vi.mocked(parkingApi.createParkingSpot).mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle = () =>
              answer === 'created'
                ? resolve(createdSpot)
                : reject(new ParkioApiError(400, apiErrorBody('BAD_REQUEST', 'Refused')));
          }),
      );
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      await waitFor(() => expect(parkingApi.createParkingSpot).toHaveBeenCalledTimes(1));
      vi.mocked(showSuccess).mockClear();

      await signInNextAccount();
      settle();
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect.soft(showSuccess).not.toHaveBeenCalled();
      expect.soft(showError).not.toHaveBeenCalled();
    });

    it('lets the user cancel the second upload like the first', async () => {
      vi.mocked(mediaApi.uploadMedia)
        .mockResolvedValueOnce(uploadedMedia())
        .mockImplementationOnce(
          (_file, _key, options) =>
            new Promise((_resolve, reject) => {
              options?.signal?.addEventListener?.('abort', () => reject(new CancellationError()));
            }),
        );
      vi.mocked(parkingApi.createParkingSpot).mockRejectedValueOnce(gone());
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);

      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      await user.click(await screen.findByRole('button', { name: 'Cancel upload' }));

      expect(await screen.findByText('Upload cancelled. Your photo and details are kept.')).toBeInTheDocument();
      expect(parkingApi.createParkingSpot).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('upload-submit-error')).not.toBeInTheDocument();
    });
  });

  it('explains a photo the account already uploaded and leads back to the photo step', async () => {
    // Stubbed like the other upload tests: with a File in its FormData a request fails before MSW sees
    // it, for the reason given in src/test/setup.ts.
    vi.mocked(mediaApi.uploadMedia).mockRejectedValue(
      new ParkioApiError(409, apiErrorBody('DUPLICATE_MEDIA', 'Duplicate media')),
    );
    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    expect(
      await screen.findByText(/already used in one of your earlier shares, for example one that was rejected or could not be reviewed/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Choose another photo' }));
    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
  });

  it('leads back to the photo step when the photo is already the photo of one of my spots', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockRejectedValue(
      new ParkioApiError(409, apiErrorBody('MEDIA_ALREADY_USED', 'Media already used')),
    );
    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    await user.click(await screen.findByRole('button', { name: 'Choose another photo' }));
    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
    // The details are not the problem: no toast or hint sends the user to fix them.
    expect(showError).not.toHaveBeenCalled();
    expect(screen.queryByText(/Your photo was uploaded successfully/)).not.toBeInTheDocument();
  });

  it('drops a used photo, so the wizard goes on only with a new one and creates the spot with it', async () => {
    vi.mocked(mediaApi.uploadMedia)
      .mockResolvedValueOnce(uploadedMedia())
      .mockResolvedValueOnce({ ...uploadedMedia(), mediaId: 'media-new' });
    vi.mocked(parkingApi.createParkingSpot)
      .mockRejectedValueOnce(new ParkioApiError(409, apiErrorBody('MEDIA_ALREADY_USED', 'Media already used')))
      .mockResolvedValueOnce(createdSpot);
    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
    await user.click(await screen.findByRole('button', { name: 'Choose another photo' }));

    await clickNext(user);
    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
    expect(screen.getByText('Choose a photo to upload')).toBeInTheDocument();

    await completePhotoStep(user, imageFile('new.jpg'));
    await clickNext(user);
    await clickNext(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();
    expect(mediaApi.uploadMedia).toHaveBeenCalledTimes(2);
    expect(vi.mocked(parkingApi.createParkingSpot).mock.calls[1]![0].mediaId).toBe('media-new');
  });

  it('adds no check-the-details toast to an outage the page already names', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockRejectedValue(
      new ParkioApiError(503, apiErrorBody('SERVICE_UNAVAILABLE', 'Service unavailable')),
    );
    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    expect(await screen.findByText(/Your photo was uploaded successfully and is kept/)).toBeInTheDocument();
    expect(screen.queryByText(/Fix the details/)).not.toBeInTheDocument();
    expect(showError).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Choose another photo' })).not.toBeInTheDocument();
  });

  it('points at the details when the server refuses what was entered', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockRejectedValue(
      new ParkioApiError(400, apiErrorBody('VALIDATION_ERROR', 'Validation failed')),
    );
    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    expect(await screen.findByText(/Your photo was uploaded successfully\. Fix the details/)).toBeInTheDocument();
    expect(showError).toHaveBeenCalledWith('Could not create spot. Please review the details and try again.');
  });

  describe('a refused-details answer (422) has one message, the page box (WSHARE-30, D-X2)', () => {
    // jsdom has no scrollIntoView: record which element asked to be scrolled into view.
    const scrolled: { element: Element; options: unknown }[] = [];
    beforeEach(() => {
      scrolled.length = 0;
      Element.prototype.scrollIntoView = function (this: Element, options?: unknown) {
        scrolled.push({ element: this, options });
      };
    });
    afterEach(() => {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    });

    async function submitRefused(error: ParkioApiError) {
      vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
      vi.mocked(parkingApi.createParkingSpot).mockRejectedValue(error);
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
    }

    const riskySpot = () =>
      new ParkioApiError(422, apiErrorBody('ILLEGAL_SPOT_REJECTED', 'A spot reported as illegal or risky cannot be created.'));

    it('names the refused detail in the box, announced, scrolled into view, and shows no toast', async () => {
      await submitRefused(riskySpot());

      const message = await screen.findByText('Spots marked risky cannot be shared.');
      expect(showError).not.toHaveBeenCalled();
      expect(scrolled).toHaveLength(1);
      expect(scrolled[0]?.element).toContainElement(message);
      expect(scrolled[0]?.options).toEqual({ block: 'center' });
      expect(message.closest('[role="alert"]')).not.toBeNull();
      const box = screen.getByTestId('upload-submit-error');
      expect(scrolled[0]?.element).toBe(box);
      expect(within(box).getByText(/Fix the details/)).toBeInTheDocument();
    });

    it('scrolls to the box and announces it again when the same answer comes twice', async () => {
      await submitRefused(riskySpot());
      const first = (await screen.findByText('Spots marked risky cannot be shared.')).closest('[role="alert"]');

      await userEvent.setup().click(screen.getByRole('button', { name: 'Upload & create spot' }));

      await waitFor(() => expect(scrolled).toHaveLength(2));
      expect(vi.mocked(parkingApi.createParkingSpot)).toHaveBeenCalledTimes(2);
      // A new alert: the box was gone while the second try ran, so a screen reader reads it again.
      const second = screen.getByText('Spots marked risky cannot be shared.').closest('[role="alert"]');
      expect(second).not.toBeNull();
      expect(second).not.toBe(first);
      expect(showError).not.toHaveBeenCalled();
    });

    it('keeps the toast, and scrolls nothing, for a 422 that refuses the photo on the upload', async () => {
      vi.mocked(mediaApi.uploadMedia).mockRejectedValue(
        new ParkioApiError(422, apiErrorBody('INVALID_IMAGE', 'Image could not be read')),
      );
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

      await waitFor(() => expect(showError).toHaveBeenCalledWith('Could not create spot. Please review the details and try again.'));
      expect(vi.mocked(parkingApi.createParkingSpot)).not.toHaveBeenCalled();
      expect(scrolled).toEqual([]);
    });

    it('keeps the toast, and scrolls nothing, for a 422 about the photo', async () => {
      await submitRefused(new ParkioApiError(422, apiErrorBody('MEDIA_NOT_READY', 'Media is not ready')));

      expect(await screen.findByText(/still in the security scan/)).toBeInTheDocument();
      expect(showError).toHaveBeenCalledWith('Could not create spot. Please review the details and try again.');
      expect(scrolled).toEqual([]);
    });
  });

  it('names the daily upload limit and when the next upload is possible', async () => {
    vi.mocked(mediaApi.uploadMedia).mockRejectedValue(
      new ParkioApiError(429, apiErrorBody('MEDIA_QUOTA_EXCEEDED', 'Daily upload limit reached'), {
        retryAfterMs: 2.5 * 3_600_000,
      }),
    );
    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    expect(
      await screen.findByText(/^[^.]*reached today's photo upload limit.*you can upload again in 3 hours\.$/),
    ).toBeInTheDocument();
    // The draft is kept and nothing points to another photo: the same one goes up later.
    expect(screen.queryByRole('button', { name: 'Choose another photo' })).not.toBeInTheDocument();
    // One sentence, one wait: no toast telling the user to review the details and retry.
    expect(showError).not.toHaveBeenCalled();
  });

  it('explains a multi-scan photo that is too large to check and leads back to the photo step', async () => {
    vi.mocked(mediaApi.uploadMedia).mockRejectedValue(
      new ParkioApiError(422, apiErrorBody('PROGRESSIVE_IMAGE_TOO_LARGE', 'Progressive image too large')),
    );
    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    expect(await screen.findByText(/saved in a format that is too large to check/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Choose another photo' }));
    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
  });

  it('says a stalled photo upload is a connection problem and keeps the draft', async () => {
    vi.mocked(mediaApi.uploadMedia).mockRejectedValue(new TimeoutError());
    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    expect(await screen.findByText(/did not finish uploading.*slow connection/)).toBeInTheDocument();
    // It was busy, not `disabled`: the keyboard is still on it.
    const again = screen.getByRole('button', { name: 'Upload & create spot' });
    expect(again).not.toHaveAttribute('aria-disabled');
    expect(again).toHaveFocus();
    expect(showError).not.toHaveBeenCalled();
  });

  it('reuses the uploaded media when create fails, then succeeds without re-uploading', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot)
      .mockRejectedValueOnce(new Error('Create failed'))
      .mockResolvedValueOnce(createdSpot);

    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);

    // First attempt: upload succeeds, create fails — media is kept for retry.
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
    expect(await screen.findByText(/Your photo was uploaded successfully/)).toBeInTheDocument();
    expect(showError).toHaveBeenCalledWith('Could not create spot. Please review the details and try again.');

    // Second attempt: create succeeds, photo is reused (no second upload).
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
    expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();

    expect(mediaApi.uploadMedia).toHaveBeenCalledTimes(1);
    expect(parkingApi.createParkingSpot).toHaveBeenCalledTimes(2);
  });

  it('clears the kept mediaId when the file is replaced, forcing a re-upload', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    // Create always fails so the uploaded media would otherwise be reused.
    vi.mocked(parkingApi.createParkingSpot).mockRejectedValue(new Error('Create failed'));

    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
    expect(await screen.findByText(/Your photo was uploaded successfully/)).toBeInTheDocument();
    expect(mediaApi.uploadMedia).toHaveBeenCalledTimes(1);

    // Back to the Photo step and replace the file — this must clear the kept media.
    await clickBack(user);
    await clickBack(user);
    await clickBack(user);
    expect(screen.getByRole('heading', { name: '1. Photo' })).toBeInTheDocument();
    await user.upload(screen.getByLabelText('Spot photo'), imageFile('replacement.jpg'));

    await clickNext(user);
    await clickNext(user);
    await clickNext(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
    await screen.findAllByText(/Your photo was uploaded successfully/);

    // The replacement file was uploaded again (mediaId was cleared).
    expect(mediaApi.uploadMedia).toHaveBeenCalledTimes(2);
  });

  it('redirects to the new spot after a successful create', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);

    renderUpload();
    const user = userEvent.setup();

    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();
    // The success panel redirects after a short delay.
    expect(await screen.findByText('Spot detail', {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it('shows typeahead suggestions when searching for a place on the Location step', async () => {
    server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })));

    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await user.type(screen.getByLabelText('Search location'), 'vali');

    expect(await screen.findByText('Vali Nevzat Ayaz Lisesi')).toBeInTheDocument();
    expect(screen.getByText('Vali Konağı Caddesi')).toBeInTheDocument();
  });

  it('fills coordinates and the empty address when a suggestion is selected', async () => {
    server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })));

    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await user.type(screen.getByLabelText('Search location'), 'vali');
    await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));

    // Coordinates and the selected-location label reflect the chosen place.
    expect(screen.getByText('38.460000, 27.100000')).toBeInTheDocument();
    expect(screen.getByText(/Selected location: Karşıyaka, İzmir/)).toBeInTheDocument();
    // The empty optional address is filled with the geocoded display name.
    expect(screen.getByLabelText('Address (optional)')).toHaveValue(
      'Vali Nevzat Ayaz Lisesi, Karşıyaka, İzmir',
    );

    // Selecting a place must not create a spot — still on the Location step.
    expect(screen.getByRole('heading', { name: '2. Location' })).toBeInTheDocument();
  });

  it('does not overwrite an address the user already typed', async () => {
    server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })));

    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await user.type(screen.getByLabelText('Address (optional)'), 'My custom address');
    await user.type(screen.getByLabelText('Search location'), 'vali');
    await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));

    expect(screen.getByLabelText('Address (optional)')).toHaveValue('My custom address');
  });

  it('updates coordinates when a point is picked on the map', async () => {
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await user.click(screen.getByRole('button', { name: 'stub-pick-location' }));

    expect(screen.getByText('41.500000, 29.500000')).toBeInTheDocument();
    expect(screen.getByText(/Selected map point/)).toBeInTheDocument();
  });

  it('focuses the reason also when the browser draws a frame before React does, and again on a second press', async () => {
    renderUpload();
    const user = userEvent.setup();
    await completePhotoStep(user);
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 0;
    });
    onTestFinished(() => frame.mockRestore());

    await clickNext(user);
    const message = await screen.findByText('Choose the location: search for a place or click the map.');
    await waitFor(() => expect(message).toHaveFocus());

    await clickNext(user);
    await waitFor(() => expect(message).toHaveFocus());
  });

  it('blocks advancing from Location until coordinates are set', async () => {
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await clickNext(user);

    // Navigation was blocked — still on the Location step.
    expect(screen.getByRole('heading', { name: '2. Location' })).toBeInTheDocument();
    // The reason is visible outside the collapsed coordinate panel, and no 0,0 pin appears.
    const message = await screen.findByText('Choose the location: search for a place or click the map.');
    expect(message).toHaveAttribute('role', 'alert');
    await vi.waitFor(() => expect(message).toHaveFocus());
    expect(screen.getByText('Not set yet')).toBeInTheDocument();
    expect(screen.getByTestId('picker')).toHaveAttribute('data-pin', 'null,null');
  });

  it('keeps the draft and shows the range error when a latitude above 90 is typed', async () => {
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await user.type(screen.getByLabelText('Address (optional)'), 'Kept address');
    await user.click(screen.getByText('Advanced coordinates'));
    await user.type(screen.getByLabelText('Longitude'), '27.1');
    await user.type(screen.getByLabelText('Latitude'), '91');
    await clickNext(user);

    expect(await screen.findByText('Latitude must be between -90 and 90')).toBeInTheDocument();
    expect(screen.getByTestId('picker')).toHaveAttribute('data-pin', 'null,null');
    expect(screen.getByLabelText('Address (optional)')).toHaveValue('Kept address');
  });

  it('accepts a decimal comma in the manual coordinates', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await user.click(screen.getByText('Advanced coordinates'));
    await user.type(screen.getByLabelText('Latitude'), '41,01');
    await user.type(screen.getByLabelText('Longitude'), '29,02');
    await clickNext(user);
    await completeDetailsStep(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    await screen.findByRole('heading', { name: 'Spot created' });
    expect(parkingApi.createParkingSpot).toHaveBeenCalledWith(
      expect.objectContaining({ latitude: 41.01, longitude: 29.02 }),
      expect.any(String),
    );
  });

  it('replaces the address of an earlier search when another place is picked', async () => {
    server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })));
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await user.type(screen.getByLabelText('Search location'), 'vali');
    await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));
    await user.clear(screen.getByLabelText('Search location'));
    await user.type(screen.getByLabelText('Search location'), 'vali');
    await user.click(await screen.findByRole('option', { name: /Vali Konağı Caddesi/ }));

    expect(screen.getByLabelText('Address (optional)')).toHaveValue('Vali Konağı Caddesi, Konak, İzmir');
  });

  it('clears a searched address when the pin is moved on the map, but keeps a typed one', async () => {
    server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })));
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await user.type(screen.getByLabelText('Search location'), 'vali');
    await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));
    await user.click(screen.getByRole('button', { name: 'stub-pick-location' }));
    expect(screen.getByLabelText('Address (optional)')).toHaveValue('');

    await user.type(screen.getByLabelText('Address (optional)'), 'Typed by me');
    await user.click(screen.getByRole('button', { name: 'stub-pick-location' }));
    expect(screen.getByLabelText('Address (optional)')).toHaveValue('Typed by me');
  });

  it('clears a searched address and its label when a coordinate is typed, but keeps a typed address', async () => {
    server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })));
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await user.type(screen.getByLabelText('Search location'), 'vali');
    await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));
    await user.click(screen.getByText('Advanced coordinates'));
    // A trailing zero is the same point: the place and its address stay.
    await user.type(screen.getByLabelText('Latitude'), '0');
    expect(screen.getByText(/Selected location: Karşıyaka, İzmir/)).toBeInTheDocument();
    expect(screen.getByLabelText('Address (optional)')).toHaveValue(
      'Vali Nevzat Ayaz Lisesi, Karşıyaka, İzmir',
    );

    await user.type(screen.getByLabelText('Latitude'), '1');
    expect(screen.getByLabelText('Address (optional)')).toHaveValue('');
    expect(screen.getByText(/Selected map point/)).toBeInTheDocument();
    expect(screen.queryByText(/Karşıyaka, İzmir/)).not.toBeInTheDocument();

    // Searching again fills the address as before; an address typed by the user survives typing.
    await user.clear(screen.getByLabelText('Search location'));
    await user.type(screen.getByLabelText('Search location'), 'vali');
    await user.click(await screen.findByRole('option', { name: /Vali Konağı Caddesi/ }));
    expect(screen.getByLabelText('Address (optional)')).toHaveValue('Vali Konağı Caddesi, Konak, İzmir');
    await user.clear(screen.getByLabelText('Address (optional)'));
    await user.type(screen.getByLabelText('Address (optional)'), 'Typed by me');
    await user.type(screen.getByLabelText('Longitude'), '5');
    expect(screen.getByLabelText('Address (optional)')).toHaveValue('Typed by me');
    expect(screen.getByText(/Selected map point/)).toBeInTheDocument();
  });

  it('drops violation reasons ticked under "illegal or risky" when another status is chosen', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
    renderUpload();
    const user = userEvent.setup();

    await completePhotoStep(user);
    await completeLocationStep(user);
    await user.click(screen.getByText('Sedan'));
    await user.selectOptions(screen.getByLabelText('Parking context'), 'STREET_PARKING');
    await user.click(screen.getByText('Illegal or risky'));
    await user.click(screen.getByText('No-parking sign'));
    await user.click(screen.getByText('Looks legal'));
    await clickNext(user);

    expect(screen.queryByText('Violation reasons')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
    await screen.findByRole('heading', { name: 'Spot created' });
    const body = vi.mocked(parkingApi.createParkingSpot).mock.calls[0]![0];
    expect(body.legalStatus).toBe('LEGAL');
    expect(body.violationReasons).toBeUndefined();
  });

  it('does not warn when navigating away from a clean wizard', async () => {
    const { router } = renderUpload();
    await router.navigate('/map');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/map');
  });

  it('does not warn when leaving a clean wizard rendered in StrictMode, as the dev app is', async () => {
    const { router } = renderUpload({ strict: true });
    await screen.findByRole('heading', { level: 1, name: 'Photo' });
    await router.navigate('/map');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/map');
  });

  it('warns after a photo is selected and cancel keeps the photo step', async () => {
    const { router } = renderUpload();
    const user = userEvent.setup();
    await user.upload(screen.getByLabelText('Spot photo'), imageFile('guard.jpg'));
    expect(screen.getByText('guard.jpg')).toBeInTheDocument();

    await router.navigate('/my-spots');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Leave parking spot sharing?' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue sharing' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/upload');
    expect(screen.getByText('guard.jpg')).toBeInTheDocument();
  });

  it('discards progress and navigates to the intended destination', async () => {
    const { router } = renderUpload();
    const user = userEvent.setup();
    await user.upload(screen.getByLabelText('Spot photo'), imageFile('leave.jpg'));
    await router.navigate('/map');
    await user.click(await screen.findByRole('button', { name: 'Leave and discard changes' }));
    expect(await screen.findByText('Map stub')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/map');
  });

  it('asks at the photo step to keep faces and plates out of the photo (PG-15)', () => {
    renderUpload();

    expect(screen.getByText('Keep faces and readable licence plates out of the photo.')).toBeInTheDocument();
    // The server writes the image anew, without its EXIF block (ImageIoImageNormalizer).
    expect(screen.getByText(/ The location stored in the photo file is removed\.$/)).toBeInTheDocument();
  });

  it.each([
    ['PENDING_VALIDATION', true],
    ['ACTIVE', false],
  ] as const)('says after sharing that the photo is checked first (%s, PG-9)', async (status, checked) => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockResolvedValue({ ...createdSpot, status });
    renderUpload();
    const user = userEvent.setup();
    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    await screen.findByRole('heading', { name: 'Spot created' });
    const note = screen.queryByText(/^Your photo is being checked, usually in under a minute\./);
    if (checked) expect(note).toBeInTheDocument();
    else expect(note).not.toBeInTheDocument();
  });

  it('says once, on the page, that the spot was created, and takes the keyboard there (LK-28)', async () => {
    vi.mocked(showSuccess).mockClear();
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
    renderUpload();
    const user = userEvent.setup();
    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    expect(await screen.findByRole('heading', { name: 'Spot created' })).toHaveFocus();
    expect(showSuccess).not.toHaveBeenCalled();
  });

  it('takes the keyboard there when the press left it on the page around the form, as in Safari (LK-28)', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
    const { container } = renderUpload();
    await advanceToReview(userEvent.setup());
    container.tabIndex = 0;
    container.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Upload & create spot' }));

    expect(await screen.findByRole('heading', { name: 'Spot created' })).toHaveFocus();
  });

  it('tells a user who has left the form by then that the spot was created (LK-28)', async () => {
    vi.mocked(showSuccess).mockClear();
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    let create!: () => void;
    vi.mocked(parkingApi.createParkingSpot).mockImplementationOnce(
      () => new Promise((resolve) => (create = () => resolve(createdSpot))),
    );
    const { router } = renderUpload();
    const user = userEvent.setup();
    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
    await waitFor(() => expect(parkingApi.createParkingSpot).toHaveBeenCalled());
    await router.navigate('/map');
    await user.click(await screen.findByRole('button', { name: 'Leave and discard changes' }));
    await screen.findByText('Map stub');
    create();

    await waitFor(() => expect(showSuccess).toHaveBeenCalledWith('Spot created.'));
    expect(showSuccess).toHaveBeenCalledTimes(1);
  });

  it('does not warn on successful submit redirect', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);

    renderUpload();
    const user = userEvent.setup();
    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
    expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();
    expect(await screen.findByText('Spot detail', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the guard active after a failed submit', async () => {
    vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    vi.mocked(parkingApi.createParkingSpot).mockRejectedValue(new Error('Create failed'));

    const { router } = renderUpload();
    const user = userEvent.setup();
    await advanceToReview(user);
    await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
    expect(await screen.findByText(/Your photo was uploaded successfully/)).toBeInTheDocument();

    await router.navigate('/map');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  describe('upload progress and cancel (E2E-WC-42, D-X3)', () => {
    type HeldUpload = {
      file: unknown;
      key: string;
      options: UploadMediaOptions | undefined;
      resolve: (media: UploadMediaResponse) => void;
    };

    /** Holds each upload open until the test answers it; an aborted signal fails it as the client does. */
    function holdUploads() {
      const uploads: HeldUpload[] = [];
      vi.mocked(mediaApi.uploadMedia).mockImplementation(
        (file, key, options) =>
          new Promise((resolve, reject) => {
            uploads.push({ file, key, options, resolve });
            options?.signal?.addEventListener?.('abort', () => reject(new CancellationError()));
          }),
      );
      return uploads;
    }

    /** The browser reports `loaded` of `total` bytes sent. */
    function sent(upload: HeldUpload, loaded: number, total: number) {
      const event = { loaded, total } as Parameters<NonNullable<UploadMediaOptions['onUploadProgress']>>[0];
      act(() => upload.options?.onUploadProgress?.(event));
    }

    const submit = () => screen.getByRole('button', { name: 'Upload & create spot' });

    it('shows the share of the photo sent as a progress bar with its percent', async () => {
      const uploads = holdUploads();
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);

      await user.click(submit());
      await waitFor(() => expect(uploads).toHaveLength(1));
      sent(uploads[0]!, 256, 1024);

      const bar = screen.getByRole('progressbar', { name: 'Uploading photo…' });
      expect(bar).toHaveAttribute('aria-valuenow', '25');
      expect(bar).toHaveAttribute('aria-valuetext', '25%');
      sent(uploads[0]!, 512, 1024);
      expect(bar).toHaveAttribute('aria-valuenow', '50');
      expect(screen.getByText('50%')).toBeInTheDocument();
      // The bar is not a live region: the status line says that the upload has started.
      expect(screen.getByText('Uploading photo…', { selector: '[role="status"]' })).toBeInTheDocument();
      const cancel = screen.getByRole('button', { name: 'Cancel upload' });
      expect(cancel).toBeEnabled();
      expect(cancel).not.toHaveAttribute('aria-disabled', 'true');
      // The second tap of a double tap on "Upload & create spot" can land on it: not a cancel.
      fireEvent.click(cancel, { detail: 2 });
      expect(uploads[0]!.options?.signal?.aborted).toBe(false);
    });

    it('Cancel stops the upload, keeps the photo and every detail, and shows no error', async () => {
      const uploads = holdUploads();
      vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
      renderUpload();
      const user = userEvent.setup();
      await completePhotoStep(user);
      await completeLocationStep(user);
      await user.type(screen.getByLabelText('Description (optional)'), 'Near the gate');
      await completeDetailsStep(user);

      await user.click(submit());
      await waitFor(() => expect(uploads).toHaveLength(1));
      sent(uploads[0]!, 300, 1024);
      await user.click(screen.getByRole('button', { name: 'Cancel upload' }));

      expect(uploads[0]!.options?.signal?.aborted).toBe(true);
      expect(await screen.findByText('Upload cancelled. Your photo and details are kept.')).toHaveAttribute(
        'role',
        'status',
      );
      // The Cancel button that had the focus is gone; the button that starts it again has it, and
      // carries the message, which the focus move could cut short.
      await waitFor(() => expect(submit()).toHaveFocus());
      expect(submit()).toHaveAccessibleDescription('Upload cancelled. Your photo and details are kept.');
      expect(screen.queryByRole('progressbar', { name: 'Uploading photo…' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('upload-submit-error')).not.toBeInTheDocument();
      expect(showError).not.toHaveBeenCalled();
      await clickBack(user);
      expect(screen.getByLabelText('Description (optional)')).toHaveValue('Near the gate');
      await clickNext(user);

      // A new try sends the same photo under the same key, so a body that did arrive is replayed.
      await user.click(submit());
      await waitFor(() => expect(uploads).toHaveLength(2));
      expect(uploads[1]!.file).toBe(uploads[0]!.file);
      expect(uploads[1]!.key).toBe(uploads[0]!.key);
      expect(screen.queryByText(/Upload cancelled/)).not.toBeInTheDocument();
      await act(async () => uploads[1]!.resolve(uploadedMedia()));
      expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();
      expect(vi.mocked(parkingApi.createParkingSpot).mock.calls[0]![0].description).toBe('Near the gate');
    });

    it('at 100 % says the photo is being processed, and once the server has answered there is nothing to cancel', async () => {
      const uploads = holdUploads();
      let created: (spot: Spot) => void = () => {};
      vi.mocked(parkingApi.createParkingSpot).mockImplementation(
        () =>
          new Promise<Spot>((resolve) => {
            created = resolve;
          }),
      );
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);

      await user.click(submit());
      await waitFor(() => expect(uploads).toHaveLength(1));
      sent(uploads[0]!, 900, 1024);
      act(() => screen.getByRole('button', { name: 'Cancel upload' }).focus());
      sent(uploads[0]!, 1024, 1024);

      // The same button, which keeps the focus it had, and does nothing when pressed.
      const processing = screen.getByRole('button', { name: 'Processing…' });
      expect(processing).toHaveAttribute('aria-disabled', 'true');
      // Not `disabled`: a disabled button would drop the focus in a browser.
      expect(processing).toBeEnabled();
      expect(processing).toHaveFocus();
      expect(screen.queryByRole('button', { name: 'Cancel upload' })).not.toBeInTheDocument();
      fireEvent.click(processing);
      expect(uploads[0]!.options?.signal?.aborted).toBe(false);

      await act(async () => uploads[0]!.resolve(uploadedMedia()));
      expect(screen.getByText('Creating spot…')).toBeInTheDocument();
      expect(screen.queryByRole('progressbar', { name: 'Uploading photo…' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Cancel upload|Processing/ })).not.toBeInTheDocument();
      await act(async () => created(createdSpot));
      expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();
    });

    it('a retry after a lost upload answer sends the same key, and a new photo gets a new one', async () => {
      vi.mocked(mediaApi.uploadMedia)
        .mockRejectedValueOnce(new TimeoutError())
        .mockRejectedValueOnce(new TimeoutError())
        .mockResolvedValueOnce(uploadedMedia());
      vi.mocked(parkingApi.createParkingSpot).mockResolvedValue(createdSpot);
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);

      await user.click(submit());
      await screen.findByTestId('upload-submit-error');
      await user.click(submit());
      await waitFor(() => expect(mediaApi.uploadMedia).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(submit()).not.toHaveAttribute('aria-busy'));
      await clickBack(user);
      await clickBack(user);
      await clickBack(user);
      await completePhotoStep(user, imageFile('other.jpg'));
      await clickNext(user);
      await clickNext(user);
      await user.click(submit());

      expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();
      const keys = vi.mocked(mediaApi.uploadMedia).mock.calls.map((call) => call[1]);
      expect(keys).toHaveLength(3);
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[0]);
    });
  });

  describe('one idempotency key per draft (#676 SHARE-02)', () => {
    /**
     * A fake create endpoint that replays by Idempotency-Key, like parking-service. The first
     * create commits but its response is lost, so the browser sees a network error.
     */
    function lostFirstResponse() {
      const committed = new Map<string, Spot>();
      const keys: string[] = [];
      server.use(
        http.post(`${API_BASE}/parking/spots`, ({ request }) => {
          const key = request.headers.get('Idempotency-Key') ?? '';
          keys.push(key);
          const replay = committed.get(key);
          if (replay) {
            return HttpResponse.json(replay, { status: 201 });
          }
          const spot: Spot = { ...createdSpot, id: `${SPOT_ID.slice(0, -1)}${committed.size + 1}` };
          committed.set(key, spot);
          return keys.length === 1 ? HttpResponse.error() : HttpResponse.json(spot, { status: 201 });
        }),
      );
      return { committed, keys };
    }

    beforeEach(() => {
      vi.mocked(mediaApi.uploadMedia).mockResolvedValue(uploadedMedia());
    });

    it('a retry after a lost response reuses the key, so no duplicate spot is created', async () => {
      const { committed, keys } = lostFirstResponse();
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);

      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      expect(await screen.findByText(/Your photo was uploaded successfully/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

      expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
      expect(committed.size).toBe(1);
    });

    it('reverting an edit after a lost response reuses the first key, so no second spot is created', async () => {
      const committed = new Map<string, Spot>();
      const keys: string[] = [];
      server.use(
        http.post(`${API_BASE}/parking/spots`, async ({ request }) => {
          const key = request.headers.get('Idempotency-Key') ?? '';
          const body = (await request.json()) as { description?: string };
          keys.push(key);
          const replay = committed.get(key);
          if (replay) {
            return HttpResponse.json(replay, { status: 201 });
          }
          if (keys.length === 1) {
            // The first create commits, but its response is lost.
            committed.set(key, createdSpot);
            return HttpResponse.error();
          }
          if (body.description) {
            // The edited create fails before it commits.
            return HttpResponse.json(
              { code: 'SERVICE_UNAVAILABLE', message: 'unavailable', traceId: 't', timestamp: '2026-11-30T09:00:00Z' },
              { status: 503 },
            );
          }
          committed.set(key, { ...createdSpot, id: `${SPOT_ID.slice(0, -1)}9` });
          return HttpResponse.json(committed.get(key), { status: 201 });
        }),
      );
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);

      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      expect(await screen.findByText(/Your photo was uploaded successfully/)).toBeInTheDocument();
      await clickBack(user);
      await user.type(screen.getByLabelText('Description (optional)'), 'Near the gate');
      await clickNext(user);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      await screen.findAllByText(/Your photo was uploaded successfully/);
      await clickBack(user);
      await user.clear(screen.getByLabelText('Description (optional)'));
      await clickNext(user);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

      expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();
      expect(keys).toHaveLength(3);
      expect(keys[1]).not.toBe(keys[0]);
      expect(keys[2]).toBe(keys[0]);
      expect(committed.size).toBe(1);
    });

    it('an edit after a failed create starts a new key', async () => {
      const { keys } = lostFirstResponse();
      renderUpload();
      const user = userEvent.setup();
      await advanceToReview(user);

      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));
      expect(await screen.findByText(/Your photo was uploaded successfully/)).toBeInTheDocument();
      await clickBack(user);
      await user.type(screen.getByLabelText('Description (optional)'), 'Near the gate');
      await clickNext(user);
      await user.click(screen.getByRole('button', { name: 'Upload & create spot' }));

      expect(await screen.findByRole('heading', { name: 'Spot created' })).toBeInTheDocument();
      expect(keys).toHaveLength(2);
      expect(keys[1]).not.toBe(keys[0]);
    });
  });

  it('shows the create-spot validation messages in Turkish (#676 SHARE-14)', async () => {
    await withLocale('tr');
    renderUpload();
    const user = userEvent.setup();

    await user.upload(screen.getByLabelText('Park yeri fotoğrafı'), imageFile());
    await user.click(screen.getByRole('button', { name: 'Devam et' }));
    await user.click(screen.getByRole('button', { name: 'Devam et' }));

    expect(await screen.findByText('Enlem gerekli')).toBeInTheDocument();
    expect(screen.getByText('Boylam gerekli')).toBeInTheDocument();

    // The field's error renders inside its label, so match the label by its start.
    await user.click(screen.getByText('Gelişmiş koordinatlar'));
    await user.type(screen.getByLabelText(/^Enlem/), '91');
    await user.type(screen.getByLabelText(/^Boylam/), '29.02');
    await user.click(screen.getByRole('button', { name: 'Devam et' }));
    expect(await screen.findByText('Enlem -90 ile 90 arasında olmalı')).toBeInTheDocument();

    await user.clear(screen.getByLabelText(/^Enlem/));
    await user.type(screen.getByLabelText(/^Enlem/), '41.01');
    await user.click(screen.getByRole('button', { name: 'Devam et' }));
    await user.click(screen.getByRole('button', { name: 'Devam et' }));

    expect(await screen.findByText('En az bir araç türü seçin')).toBeInTheDocument();
    expect(screen.getByText('Park bağlamını seçin')).toBeInTheDocument();
    expect(screen.getByText('Yasal durumu seçin')).toBeInTheDocument();
    expect(screen.queryByText(/is required|Select at least/)).not.toBeInTheDocument();
  });
});
