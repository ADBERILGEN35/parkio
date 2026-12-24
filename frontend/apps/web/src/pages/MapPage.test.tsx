import type { GeocodeResult, MunicipalFacility, PublicSpot, SmartReturnSettings } from '@parkio/types';
import { fireEvent, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, delay } from 'msw';
import { createPortal } from 'react-dom';
import { toast as sonner } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { AppToaster } from '@/components/AppToaster';
import { meKeys, parkingKeys } from '@/data/keys';
import { clearUserSessionQueries } from '@/data/sessionQueryCache';
import * as toast from '@/lib/toast';
import { resetRoadsidePublicationForTests } from '@/lib/roadsideInventory';
import { AUTOCOMPLETE_DEBOUNCE_MS } from '@/lib/usePlaceAutocomplete';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { makeMunicipalFacility } from '@/test/municipalFixtures';
import {
  createTestAppRuntime,
  renderWithProviders as renderWithBaseProviders,
  resetAuth,
  signInAs,
  withLocale,
} from '@/test/utils';
import { MapPage } from './MapPage';
// Files the page loads on demand. Loaded with the tests, they are there when a test waits a second for them.
import '@/components/parking/parkingOnDemand';
import '@/features/smart-parking-assistant/MapAssistant';

let runtime: WebAppRuntime;
const TEST_NOW = new Date('2026-07-25T22:00:00.000Z');

beforeEach(() => {
  // Parking-session fixtures below are intended to be 12h old. Pin Date without
  // replacing real timers so debounce and user-event behavior remain representative.
  vi.setSystemTime(TEST_NOW);
  stubView.widthMeters = 1_300;
});

afterEach(() => {
  // First, while a fake clock may be on: restored after it, a spy on a fake timer would put that
  // timer over the real one, and every later test would wait for ever.
  vi.restoreAllMocks();
  vi.useRealTimers();
  // Each test starts in a tab that has not heard yet whether roadside rows are published.
  resetRoadsidePublicationForTests();
});

function renderWithProviders(
  ui: Parameters<typeof renderWithBaseProviders>[0],
  options: Parameters<typeof renderWithBaseProviders>[1] = {},
) {
  return renderWithBaseProviders(ui, { ...options, runtime });
}

// Whether each render asked for fanned-out municipal markers: only Public Explore does (Asana 1219147334320125).
const fanOutRequests = vi.hoisted(() => [] as Array<boolean | undefined>);
const communityFanOutRequests = vi.hoisted(() => [] as Array<boolean | undefined>);
// The width of the visible map the stub reports with each settled view: about street zoom on a laptop.
const stubView = vi.hoisted(() => ({ widthMeters: 1_300 }));
// What the page told the map about its panels in the last render.
const stubMapProps = vi.hoisted(() => ({
  last: {} as {
    centerInUncovered?: boolean;
    zoom?: number;
    /** The car parks with a marker, the chosen one, and since when the page has its numbers. */
    carParks: string[];
    chosenCarPark?: string | null;
    chosenReadAt?: number;
  },
  tileNotice: false,
}));

// Leaflet can't render in jsdom; stub the map. It exposes the resolved center so
// the fallback viewport can be asserted, plus a button that simulates clicking
// the map to set the search center.
vi.mock('@/components/map/NearbySpotsMap', () => ({
  NearbySpotsMap: ({
    center,
    onPickCenter,
    spots = [],
    municipalFacilities = [],
    selectedMunicipalId,
    selectedMunicipalClock,
    onSelectSpot,
    onSelectMunicipalFacility,
    parkedCar,
    parkedCarSelected,
    onSelectParkedCar,
    onFocusParkedCar,
    ariaLabel,
    ariaDescription,
    selectionSummary,
    fanOutMunicipalMarkers,
    fanOutCommunityMarkers,
    onViewCenterChange,
    onStyleUnavailable,
    onStyleRecovered,
    recenterRequest = 0,
    resultFocusRequest,
    parkedCarFocusRequest,
    centerInUncovered,
    tileNoticeTarget,
    zoom,
    onLocate,
    locating,
    showFloatingControls,
  }: {
    zoom?: number;
    onLocate?: () => void;
    locating?: boolean;
    showFloatingControls?: boolean;
    parkedCarFocusRequest?: { latitude: number; longitude: number } | null;
    centerInUncovered?: boolean;
    tileNoticeTarget?: HTMLElement | null;
    onStyleUnavailable?: () => void;
    onStyleRecovered?: () => void;
    recenterRequest?: number;
    resultFocusRequest?: { latitude: number; longitude: number; token: number } | null;
    center: { lat: number; lng: number };
    onPickCenter: (lat: number, lng: number) => void;
    spots?: PublicSpot[];
    municipalFacilities?: { id: string }[];
    selectedMunicipalId?: string | null;
    selectedMunicipalClock?: { receivedAtMs?: number };
    onSelectSpot?: (id: string | null) => void;
    onSelectMunicipalFacility?: (id: string | null) => void;
    parkedCar?: { latitude: number; longitude: number } | null;
    parkedCarSelected?: boolean;
    onSelectParkedCar?: () => void;
    onFocusParkedCar?: () => void;
    ariaLabel?: string;
    ariaDescription?: string;
    selectionSummary?: string | null;
    fanOutMunicipalMarkers?: boolean;
    fanOutCommunityMarkers?: boolean;
    onViewCenterChange?: (center: { lat: number; lng: number }, viewWidthMeters: number, byUser: boolean) => void;
  }) => {
    stubMapProps.last = {
      centerInUncovered,
      zoom,
      carParks: municipalFacilities.map(({ id }) => id),
      chosenCarPark: selectedMunicipalId,
      chosenReadAt: selectedMunicipalClock?.receivedAtMs,
    };
    fanOutRequests.push(fanOutMunicipalMarkers);
    communityFanOutRequests.push(fanOutCommunityMarkers);
    return (
    <div role="region" aria-label={ariaLabel} aria-describedby="stub-map-description stub-map-selection">
      <span id="stub-map-description">{ariaDescription}</span>
      <span id="stub-map-selection" data-testid="stub-map-selection" role="status" aria-live="polite">
        {selectionSummary}
      </span>
      <span data-testid="map-center">{`${center.lat},${center.lng}`}</span>
      {/* On the map's control rail, where the page shows it. */}
      {showFloatingControls ? (
        <button
          type="button"
          data-testid="stub-rail-locate"
          aria-label="Use my location"
          aria-disabled={locating}
          onClick={onLocate}
        />
      ) : null}
      {/* The map's notice about its tiles, which it draws in the page's top overlay. */}
      {stubMapProps.tileNotice && tileNoticeTarget
        ? createPortal(<button type="button">stub-tile-retry</button>, tileNoticeTarget)
        : null}
      <span data-testid="stub-recenter-request">{recenterRequest}</span>
      <span data-testid="stub-result-focus">
        {resultFocusRequest
          ? `${resultFocusRequest.latitude},${resultFocusRequest.longitude}#${resultFocusRequest.token}`
          : ''}
      </span>
      <span data-testid="stub-spot-count">{spots.length}</span>
      <span data-testid="stub-municipal-count">{municipalFacilities.length}</span>
      {/* The style failing, and loading after the map's own retry. */}
      <button type="button" onClick={() => onStyleUnavailable?.()}>
        stub-style-failed
      </button>
      {onStyleRecovered ? (
        <button type="button" onClick={() => onStyleRecovered()}>
          stub-style-recovered
        </button>
      ) : null}
      <button type="button" onClick={() => onPickCenter(41.5, 29.5)}>
        stub-pick-center
      </button>
      {/* Stands in for the user panning the map to Ankara: MapLibre reports the settled view. */}
      <button
        type="button"
        onClick={() => onViewCenterChange?.({ lat: 39.9208, lng: 32.8541 }, stubView.widthMeters, true)}
      >
        stub-pan-to-ankara
      </button>
      {/* A settled view about 110 m north of the centre the page gave the map. */}
      <button
        type="button"
        onClick={() => onViewCenterChange?.({ lat: center.lat + 0.001, lng: center.lng }, stubView.widthMeters, true)}
      >
        stub-nudge-map
      </button>
      {/* A settled view about 2 km north of that centre. */}
      <button
        type="button"
        onClick={() => onViewCenterChange?.({ lat: center.lat + 0.018, lng: center.lng }, stubView.widthMeters, true)}
      >
        stub-pan-2km
      </button>
      {/* The map settling, not moved by the user, about 2 km north of that centre and at it. */}
      <button
        type="button"
        onClick={() => onViewCenterChange?.({ lat: center.lat + 0.018, lng: center.lng }, stubView.widthMeters, false)}
      >
        stub-settle-2km-away
      </button>
      <button
        type="button"
        onClick={() => onViewCenterChange?.({ lat: center.lat, lng: center.lng }, stubView.widthMeters, false)}
      >
        stub-settle-at-center
      </button>
      {/* The map settling, not moved by the user, at 38.5,27.2: where the tests' location fix is. */}
      <button
        type="button"
        onClick={() => onViewCenterChange?.({ lat: 38.5, lng: 27.2 }, stubView.widthMeters, false)}
      >
        stub-settle-at-located-point
      </button>
      {spots[0] ? (
        <button type="button" onClick={() => onSelectSpot?.(spots[0].id)}>
          stub-select-first-spot
        </button>
      ) : null}
      {municipalFacilities[0] ? (
        <button type="button" onClick={() => onSelectMunicipalFacility?.(municipalFacilities[0].id)}>
          stub-select-first-facility
        </button>
      ) : null}
      {parkedCar ? (
        <>
          <span
            data-testid="stub-parked-car"
            data-lat={parkedCar.latitude}
            data-lng={parkedCar.longitude}
            data-selected={parkedCarSelected ? 'true' : 'false'}
          />
          <span data-testid="stub-parked-car-focus">
            {parkedCarFocusRequest ? `${parkedCarFocusRequest.latitude},${parkedCarFocusRequest.longitude}` : ''}
          </span>
          <button type="button" onClick={() => onSelectParkedCar?.()}>
            stub-select-parked-car
          </button>
          <button type="button" onClick={() => onFocusParkedCar?.()}>
            stub-recenter-parked-car
          </button>
        </>
      ) : null}
    </div>
    );
  },
}));

// WMAP-18: the quick actions and the recommendations as buttons that pick a favourite car park or a
// recommended place. Only rendered with the assistant on, which no other test here turns on.
const assistantPicks = vi.hoisted(() => ({
  favouriteFacilityId: '',
  candidate: null as import('@parkio/types').ParkingCandidate | null,
}));
vi.mock('@/features/smart-parking-assistant', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/smart-parking-assistant')>();
  return {
    ...actual,
    // As in the real bar the list closes with the pick, which puts the focus on the button that opened it.
    QuickActionsBar: ({ onSelectFavouriteParking }: { onSelectFavouriteParking: (facilityId: string) => void }) => (
      <>
        <button type="button" id="stub-favourites">
          stub-favourites
        </button>
        <button
          type="button"
          onClick={() => {
            document.getElementById('stub-favourites')!.focus();
            onSelectFavouriteParking(assistantPicks.favouriteFacilityId);
          }}
        >
          stub-favourite-parking
        </button>
      </>
    ),
    RecommendationsPanel: ({
      onSelectCandidate,
    }: {
      onSelectCandidate: (candidate: import('@parkio/types').ParkingCandidate) => void;
    }) => (
      <button type="button" onClick={() => onSelectCandidate(assistantPicks.candidate!)}>
        stub-recommended-place
      </button>
    ),
  };
});

/** Replace the browser Geolocation API for a single test. */
function stubGeolocation(value: Partial<Geolocation> | undefined) {
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value });
}

const originalGeolocation = navigator.geolocation;

/**
 * A browser that has not answered the position request yet: the page neither moves nor searches on
 * its own. The default here; a test of a fix, a refusal or a failure stubs its own answer.
 */
const UNANSWERED_GEOLOCATION: Partial<Geolocation> = { getCurrentPosition: () => undefined };

/** A window whose `matchMedia` answers the page's width and height conditions from the given size. */
function stubWindowSize(width: number, height: number) {
  let size = { width, height };
  const matches = (query: string) => {
    const conditions = [...query.matchAll(/\((min|max)-(width|height): ([\d.]+)rem\)/g)];
    return (
      conditions.length > 0 &&
      conditions.every(([, bound, side, rem]) => {
        const actual = size[side as 'width' | 'height'];
        // The page's queries count in rem, 16 px each at the browser's normal text size.
        const limit = Number(rem) * 16;
        return bound === 'min' ? actual >= limit : actual <= limit;
      })
    );
  };
  const listeners = new Map<(event: MediaQueryListEvent) => void, string>();
  const previous = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      media: query,
      get matches() {
        return matches(query);
      },
      onchange: null,
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.set(listener, query);
      },
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
  return {
    resize(nextWidth: number, nextHeight: number) {
      size = { width: nextWidth, height: nextHeight };
      [...listeners].forEach(([listener, query]) =>
        listener({ matches: matches(query), media: query } as MediaQueryListEvent),
      );
    },
    restore() {
      if (previous) {
        Object.defineProperty(window, 'matchMedia', previous);
      } else {
        delete (window as { matchMedia?: unknown }).matchMedia;
      }
    },
  };
}

/** A window that is a phone or a desktop, and can change between the two. */
function stubDesktopQuery(initial: boolean) {
  const size = (desktop: boolean): [number, number] => (desktop ? [1280, 800] : [390, 844]);
  const stub = stubWindowSize(...size(initial));
  return {
    set: (next: boolean) => stub.resize(...size(next)),
    restore: stub.restore,
  };
}

function restoreGeolocation() {
  stubGeolocation(originalGeolocation);
}

/** Wait until discovery chrome leaves the loading summary copy. */
async function expectSettledMapSheetSummary(text: string | RegExp) {
  await waitFor(() => {
    expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent(text);
  });
}

/** Wait until municipal list data settles (section shell can render while loading). */
async function expectMunicipalFacilityLoaded(displayName: string, expectedMapCount: string) {
  expect(await screen.findByText(displayName)).toBeInTheDocument();
  await waitFor(() => {
    expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent(expectedMapCount);
    expect(screen.queryByTestId('municipal-facility-loading')).not.toBeInTheDocument();
  });
}

/** Backend geocoding endpoint — the browser no longer calls Nominatim directly (ADR-014). */
const GEOCODING_URL = `${API_BASE}/geocoding/search`;

/** Already-mapped GeocodeResult, as the backend now returns it (server-side mapping). */
function geocodeResult(overrides: Partial<GeocodeResult> = {}): GeocodeResult {
  return {
    id: '1',
    displayName: 'Konak Pier, Konak, İzmir, Türkiye',
    primary: 'Konak Pier',
    secondary: 'Konak, İzmir',
    lat: 38.42,
    lng: 27.14,
    ...overrides,
  };
}

/** Two "vali" matches used to exercise the typeahead dropdown. */
const valiItems: GeocodeResult[] = [
  geocodeResult({
    id: '11',
    primary: 'Vali Nevzat Ayaz Lisesi',
    secondary: 'Karşıyaka, İzmir',
    displayName: 'Vali Nevzat Ayaz Lisesi, Karşıyaka, İzmir',
    lat: 38.46,
    lng: 27.1,
  }),
  geocodeResult({
    id: '12',
    primary: 'Vali Konağı Caddesi',
    secondary: 'Konak, İzmir',
    displayName: 'Vali Konağı Caddesi, Konak, İzmir',
    lat: 38.41,
    lng: 27.13,
  }),
];

/** Real-timer wait used to let the typeahead debounce window elapse. */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function openSearchOptions(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Search options' }));
}

const spot: PublicSpot = {
  id: '0b8f6c3a-0000-0000-0000-000000000010',
  mediaId: '0b8f6c3a-0000-0000-0000-000000000011',
  latitude: 41.51,
  longitude: 29.51,
  addressText: 'Stub Address 7',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  // Still listed at TEST_NOW: the map drops spots past expiresAt (#669).
  expiresAt: '2999-01-01T00:00:00Z',
  createdAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
};

const smartReturnSettings: SmartReturnSettings = {
  enabled: true,
  homeLatitude: 38.4237,
  homeLongitude: 27.1428,
  homeLabel: 'Konak',
  defaultReturnTime: '18:30',
  reminderLeadMinutes: 15,
  lastPromptDate: '2026-06-28',
  todayStatus: 'LEFT_BY_CAR',
  todayExpectedReturnAt: '2026-06-28T19:00:00Z',
  todayReturnCheckCompletedAt: null,
  todayNotificationSentAt: null,
};

const ENGLISH_FORM = {
  options: 'Search options',
  lat: 'Latitude',
  lng: 'Longitude',
  radius: 'Search radius (metres)',
  search: 'Search nearby',
};
const TURKISH_FORM = {
  options: 'Arama seçenekleri',
  lat: 'Enlem',
  lng: 'Boylam',
  radius: 'Arama yarıçapı (metre)',
  search: 'Yakında ara',
};

describe('MapPage', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    // Shell unread badge fetches notifications on mount when AppShell is rendered.
    server.use(http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])));
    server.use(
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
    );
    // Default: no ACTIVE Parking Session (HTTP 204). Individual tests override.
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );
    // Default: no position yet, so the map shows the İzmir fallback and does not search on its
    // own. Individual tests override this as needed.
    stubGeolocation(UNANSWERED_GEOLOCATION);
  });

  it('initializes to the İzmir fallback center while no position has come', async () => {
    renderWithProviders(<MapPage />);

    expect(await screen.findByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
    // No search runs automatically for the fallback viewport.
    expect(screen.getByText('Search for nearby spots')).toBeInTheDocument();
  });

  it.each([
    ['desktop', true],
    ['phone', false],
  ])('names the page with one level-one heading on a %s', async (_, isDesktop) => {
    const desktop = stubDesktopQuery(isDesktop);
    try {
      renderWithProviders(<MapPage />);
      await screen.findByTestId('map-center');

      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(screen.getByRole('heading', { level: 1, name: 'Find parking' })).toBeInTheDocument();
    } finally {
      desktop.restore();
    }
  });

  it('keeps its municipal markers where they are: fan-out is for Public Explore only', async () => {
    fanOutRequests.length = 0;
    renderWithProviders(<MapPage />);

    await screen.findByTestId('map-center');
    expect(fanOutRequests.length).toBeGreaterThan(0);
    expect(fanOutRequests.every((requested) => requested === undefined)).toBe(true);
  });

  it('fans out its community spot markers that would cover one another (E2E-WB-08)', async () => {
    communityFanOutRequests.length = 0;
    renderWithProviders(<MapPage />);

    await screen.findByTestId('map-center');
    expect(communityFanOutRequests.length).toBeGreaterThan(0);
    expect(communityFanOutRequests.every((requested) => requested === true)).toBe(true);
  });

  it('auto-fills coordinates and searches when geolocation succeeds on mount', async () => {
    const facilityCalls: URLSearchParams[] = [];
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, ({ request }) => {
        facilityCalls.push(new URL(request.url).searchParams);
        return HttpResponse.json([]);
      }),
    );
    stubGeolocation({
      getCurrentPosition: (success) =>
        success({ coords: { latitude: 38.42, longitude: 27.14 } } as GeolocationPosition),
    });

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();

    // Coordinates are still synced, but Q4 keeps them behind the compact
    // mobile search options panel.
    await openSearchOptions(user);
    expect(await screen.findByDisplayValue('38.42')).toBeInTheDocument();
    expect(screen.getByLabelText('Longitude')).toHaveValue('27.14');
    // Search ran without the user pressing "Search nearby".
    const cardLink = await screen.findByRole('link', { name: 'Stub Address 7' });
    expect(cardLink).toHaveAttribute('href', `/spots/${spot.id}`);
    await waitFor(() => expect(facilityCalls.length).toBeGreaterThan(0));
    expect(facilityCalls[0].get('radiusMeters')).toBe('5000');
  });

  it('takes a position of the last half minute on the way to the map, and a new one for the button (PF-5)', async () => {
    const maximumAges: Array<number | undefined> = [];
    stubGeolocation({
      getCurrentPosition: (success, _error, options) => {
        maximumAges.push(options?.maximumAge);
        success({ coords: { latitude: 38.42, longitude: 27.14 } } as GeolocationPosition);
      },
    });
    renderWithProviders(<MapPage />);
    await waitFor(() => expect(maximumAges).toEqual([30_000]));

    await userEvent.setup().click(screen.getAllByRole('button', { name: 'Use my location' })[0]);

    expect(maximumAges).toEqual([30_000, 0]);
  });

  it('opens Smart Return map view from the current user saved home area without geolocation', async () => {
    let geolocationCalled = false;
    let nearbyUrl: URL | undefined;
    stubGeolocation({
      getCurrentPosition: () => {
        geolocationCalled = true;
      },
    });
    server.use(
      http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturnSettings)),
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        nearbyUrl = new URL(request.url);
        return HttpResponse.json([spot]);
      }),
    );

    renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });

    expect(await screen.findByText('Showing parking near your saved home.')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Stub Address 7' })).toBeInTheDocument();
    expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
    expect(nearbyUrl?.searchParams.get('lat')).toBe('38.4237');
    expect(nearbyUrl?.searchParams.get('lng')).toBe('27.1428');
    expect(geolocationCalled).toBe(false);
  });

  // #717: after midnight, the first refetch brings user-service's rolled-over today state. The map
  // reads only the home area, so it must not jump back to it.
  it('keeps a moved Smart Return map in place when a refetch changes only the today state', async () => {
    let served: SmartReturnSettings = { ...smartReturnSettings, todayDate: '2026-06-28' };
    server.use(
      http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(served)),
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
    );
    renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
    const user = userEvent.setup();
    expect(await screen.findByText('Showing parking near your saved home.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428'));

    await user.click(screen.getByRole('button', { name: 'stub-pick-center' }));
    expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');

    served = {
      ...smartReturnSettings,
      todayStatus: 'UNKNOWN',
      todayExpectedReturnAt: null,
      todayDate: null,
    };
    await act(async () => {
      await runtime.queryClient.refetchQueries({ queryKey: meKeys.smartReturn() });
      // React Query batches observer updates on a timer; let the page render the new payload.
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(runtime.queryClient.getQueryData<SmartReturnSettings>(meKeys.smartReturn())?.todayStatus).toBe(
      'UNKNOWN',
    );
    expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');
  });

  // #738: only a change of the home area moves the Smart Return map home.
  describe('Smart Return map home centring (#738)', () => {
    function serveSmartReturn(settings: () => SmartReturnSettings) {
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(settings())),
        http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      );
    }

    async function openAndMoveTheMap() {
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      const user = userEvent.setup();
      expect(await screen.findByText('Showing parking near your saved home.')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428'));
      await user.click(screen.getByRole('button', { name: 'stub-pick-center' }));
      expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');
    }

    it('keeps a moved map in place across the desktop breakpoint', async () => {
      const desktop = stubDesktopQuery(false);
      try {
        serveSmartReturn(() => smartReturnSettings);
        await openAndMoveTheMap();

        // Rotating a tablet across the desktop breakpoint.
        await act(async () => {
          desktop.set(true);
        });

        expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');
      } finally {
        desktop.restore();
      }
    });

    it('keeps a moved map in place across a language change', async () => {
      serveSmartReturn(() => smartReturnSettings);
      await openAndMoveTheMap();

      await act(async () => {
        await withLocale('tr');
      });

      expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');
    });

    it('moves the map to the new home when a refetch changes the home area', async () => {
      let served: SmartReturnSettings = smartReturnSettings;
      serveSmartReturn(() => served);
      await openAndMoveTheMap();

      served = { ...smartReturnSettings, homeLatitude: 38.45, homeLongitude: 27.2 };
      await act(async () => {
        await runtime.queryClient.refetchQueries({ queryKey: meKeys.smartReturn() });
        // React Query batches observer updates on a timer; let the page render the new payload.
        await new Promise((resolve) => setTimeout(resolve, 50));
      });

      expect(screen.getByTestId('map-center')).toHaveTextContent('38.45,27.2');
    });
  });

  describe('Smart Return started from a map that is open already (WM-3)', () => {
    function openPlainMap() {
      const asked = { preferences: 0 };
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturnSettings)),
        http.get(`${API_BASE}/users/me/preferences`, () => {
          asked.preferences += 1;
          return HttpResponse.json({ preferredRadiusMeters: 2500, notificationsEnabled: true, preferredLocale: 'en' });
        }),
        http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      );
      const { router } = renderWithProviders(<MapPage />, { initialEntries: ['/map?lat=41.5&lng=29.5'] });
      return { router, asked };
    }
    const atHome = () => waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428'));

    it('goes home, and stays there when a position asked for before comes late', async () => {
      let fix: () => void = () => undefined;
      stubGeolocation({
        getCurrentPosition: (success) => {
          fix = () => success({ coords: { latitude: 38.5, longitude: 27.2 } } as GeolocationPosition);
        },
      });
      const { router, asked } = openPlainMap();
      await userEvent.setup().click(await screen.findByRole('button', { name: 'Use my location' }));
      // The stored distance is asked for only where it is used.
      expect(asked.preferences).toBe(0);
      await act(() => router.navigate('/map?smartReturn=1'));
      await atHome();
      expect(asked.preferences).toBe(1);

      act(() => fix());

      expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
      expect(screen.getByRole('button', { name: 'Use my location' })).not.toHaveAttribute('aria-disabled', 'true');
    });

    it('goes home, and drops the single hit of a search typed before that', async () => {
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      let answered = false;
      const { router } = openPlainMap();
      server.use(
        http.get(GEOCODING_URL, async () => {
          await held;
          answered = true;
          return HttpResponse.json({ results: [valiItems[0]] });
        }),
      );
      await userEvent.setup().type(await screen.findByLabelText('Search location'), 'vali{Enter}');
      await act(() => router.navigate('/map?smartReturn=1'));
      await atHome();

      answer();
      await waitFor(() => expect(answered).toBe(true));
      await act(() => wait(50));

      expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
    });

    it('waits for the distance also on a map that has been open for a while', async () => {
      const now = Date.now();
      vi.useRealTimers();
      vi.useFakeTimers({ now, shouldAdvanceTime: true });
      try {
        const { router } = openPlainMap();
        const searched: (string | null)[] = [];
        server.use(
          http.get(`${API_BASE}/users/me/preferences`, async () => {
            await delay(500);
            return HttpResponse.json({ preferredRadiusMeters: 2500, notificationsEnabled: true, preferredLocale: 'en' });
          }),
          http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
            searched.push(new URL(request.url).searchParams.get('radius'));
            return HttpResponse.json([spot]);
          }),
        );
        await act(() => vi.advanceTimersByTimeAsync(4_000));
        searched.length = 0;

        await act(() => router.navigate('/map?smartReturn=1'));
        await atHome();

        await waitFor(() => expect(searched).toEqual(['2500']));
      } finally {
        vi.useRealTimers();
      }
    });

    it('goes home again when it is started once more, after a search elsewhere', async () => {
      const { router } = openPlainMap();
      await act(() => router.navigate('/map?smartReturn=1'));
      await atHome();
      await userEvent.setup().click(screen.getByRole('button', { name: 'stub-pick-center' }));
      expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');

      await act(() => router.navigate('/map'));
      await act(() => router.navigate('/map?smartReturn=1'));

      await atHome();
    });
  });

  describe('a position the browser knows only roughly (WM-22)', () => {
    const approximate = 'Your location is only approximate. Search for a place for more accurate results.';

    async function openAt(accuracy: number) {
      const searched: string[] = [];
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
          searched.push(new URL(request.url).search);
          return HttpResponse.json([spot]);
        }),
      );
      stubGeolocation({
        getCurrentPosition: (success) =>
          success({ coords: { latitude: 38.5, longitude: 27.2, accuracy } } as GeolocationPosition),
      });
      renderWithProviders(<MapPage />);
      await waitFor(() => expect(searched).toEqual(['?lat=38.5&lng=27.2']));
      expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2');
    }

    it('searches there, but shows the city instead of a street, and says so until the next search', async () => {
      await openAt(5_000);

      expect(stubMapProps.last.zoom).toBe(12);
      expect(screen.getByText(approximate)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Use my location' })).not.toHaveAttribute('aria-disabled', 'true');

      await userEvent.setup().click(screen.getByRole('button', { name: 'stub-pick-center' }));
      expect(screen.queryByText(approximate)).not.toBeInTheDocument();
    });

    it.each([30, 1_000])('shows the street of a position known to %d m', async (accuracy) => {
      await openAt(accuracy);

      expect(stubMapProps.last.zoom).toBe(15);
      expect(screen.queryByText(approximate)).not.toBeInTheDocument();
    });
  });

  it('takes the Smart Return banner away once the user searches elsewhere (WM-11)', async () => {
    server.use(
      http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturnSettings)),
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
    );
    renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
    expect(await screen.findByText('Showing parking near your saved home.')).toBeInTheDocument();
    expect(screen.getByText('Near your saved home area')).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: 'stub-pick-center' }));

    expect(await screen.findByText('Near selected map point')).toBeInTheDocument();
    expect(screen.queryByText('Showing parking near your saved home.')).not.toBeInTheDocument();
  });

  describe('Smart Return distance (EN-3)', () => {
    async function openSmartReturnMap(preferences: () => Response, url = '/map?smartReturn=1') {
      const searched: string[] = [];
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturnSettings)),
        http.get(`${API_BASE}/users/me/preferences`, preferences),
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
          searched.push(new URL(request.url).search);
          return HttpResponse.json([spot]);
        }),
      );
      const { router } = renderWithProviders(<MapPage />, { initialEntries: [url] });
      expect(await screen.findByText('Showing parking near your saved home.')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));
      return { searched, router };
    }
    const storedDistance = (preferredRadiusMeters: number) => () =>
      HttpResponse.json({ preferredRadiusMeters, notificationsEnabled: true, preferredLocale: 'en' });

    it('searches around the home with the stored distance, and with the usual one once the banner is closed', async () => {
      const { searched, router } = await openSmartReturnMap(storedDistance(2500));
      expect(searched).toEqual(['?lat=38.4237&lng=27.1428&radius=2500']);
      // The distance is the account's, not one typed into the form: the URL does not carry it.
      expect(router.state.location.search).toBe('?smartReturn=1');

      await userEvent.setup().click(screen.getByRole('button', { name: 'Dismiss Smart Return notice' }));

      await waitFor(() =>
        expect(searched).toEqual(['?lat=38.4237&lng=27.1428&radius=2500', '?lat=38.4237&lng=27.1428']),
      );
      expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
    });

    it('waits for the distance, and does not search once without and once with it', async () => {
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const searched: string[] = [];
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturnSettings)),
        http.get(`${API_BASE}/users/me/preferences`, async () => {
          await held;
          return storedDistance(2500)();
        }),
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
          searched.push(new URL(request.url).search);
          return HttpResponse.json([spot]);
        }),
      );
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await waitFor(() => expect(runtime.queryClient.getQueryData(meKeys.smartReturn())).toBeDefined());
      await act(() => wait(50));
      expect(searched).toEqual([]);

      answer();

      await waitFor(() => expect(searched).toEqual(['?lat=38.4237&lng=27.1428&radius=2500']));
    });

    it('does not wait longer than 3 s for the distance, and takes it when it comes after all', async () => {
      const now = Date.now();
      vi.useRealTimers();
      vi.useFakeTimers({ now, shouldAdvanceTime: true });
      try {
        let answer: () => void = () => undefined;
        const held = new Promise<void>((resolve) => {
          answer = resolve;
        });
        const searched: string[] = [];
        server.use(
          http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturnSettings)),
          http.get(`${API_BASE}/users/me/preferences`, async () => {
            await held;
            return storedDistance(2500)();
          }),
          http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
            searched.push(new URL(request.url).search);
            return HttpResponse.json([spot]);
          }),
        );
        renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
        await act(() => vi.advanceTimersByTimeAsync(2_000));
        expect(searched).toEqual([]);

        await act(() => vi.advanceTimersByTimeAsync(1_500));
        await waitFor(() => expect(searched).toEqual(['?lat=38.4237&lng=27.1428&radius=1000']));
        expect(screen.getByText('Showing parking near your saved home.')).toBeInTheDocument();

        answer();
        await waitFor(() =>
          expect(searched).toEqual(['?lat=38.4237&lng=27.1428&radius=1000', '?lat=38.4237&lng=27.1428&radius=2500']),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('searches elsewhere with the usual distance', async () => {
      const { searched } = await openSmartReturnMap(storedDistance(300));

      await userEvent.setup().click(screen.getByRole('button', { name: 'stub-pick-center' }));

      await waitFor(() =>
        expect(searched).toEqual(['?lat=38.4237&lng=27.1428&radius=300', '?lat=41.5&lng=29.5']),
      );
    });

    it('does not say that a selected spot is gone when only the smaller distance leaves it out', async () => {
      const said = vi.spyOn(toast, 'showInfo');
      await openSmartReturnMap(storedDistance(2500));
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) =>
          HttpResponse.json(new URL(request.url).searchParams.get('radius') === '2500' ? [spot] : []),
        ),
      );
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'stub-select-first-spot' }));
      expect(screen.getByTestId('selected-spot-preview')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Dismiss Smart Return notice' }));

      await waitFor(() => expect(screen.queryByTestId('selected-spot-preview')).not.toBeInTheDocument());
      expect(said).not.toHaveBeenCalled();
    });

    it('takes 1,000 m where the stored distance cannot be read', async () => {
      const { searched } = await openSmartReturnMap(() => new HttpResponse(null, { status: 500 }));

      expect(searched).toEqual(['?lat=38.4237&lng=27.1428&radius=1000']);
    });

    it('takes a radius in the URL before the stored distance', async () => {
      const { searched } = await openSmartReturnMap(storedDistance(300), '/map?smartReturn=1&radius=2000');

      expect(searched).toEqual(['?lat=38.4237&lng=27.1428&radius=2000']);
    });
  });

  describe('Smart Return map whose settings cannot be read (WM-12)', () => {
    const failure = 'Your saved home could not be loaded.';

    /** The settings answer 500 until `settings.fail` is false. */
    function serveFailingSettings() {
      const settings = { fail: true, requests: 0 };
      const searched: string[] = [];
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, () => {
          settings.requests += 1;
          return settings.fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(smartReturnSettings);
        }),
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
          const query = new URL(request.url).searchParams;
          searched.push(`${query.get('lat')},${query.get('lng')}`);
          return HttpResponse.json([spot]);
        }),
      );
      return { settings, searched };
    }

    it('keeps saying so, with the focus on the button, while a retry runs and fails', async () => {
      serveFailingSettings();
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await screen.findByText(failure);
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      let retries = 0;
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, async () => {
          retries += 1;
          await held;
          return new HttpResponse(null, { status: 500 });
        }),
      );
      const retry = screen.getByRole('button', { name: 'Try again' });

      await userEvent.setup().click(retry);
      await waitFor(() => expect(retries).toBe(1));
      await act(() => wait(30));

      expect(screen.getByText(failure)).toBeInTheDocument();
      expect(retry).toHaveFocus();

      answer();
      await act(() => wait(50));
      expect(screen.getByText(failure)).toBeInTheDocument();
      expect(retry).toHaveFocus();
    });

    it('goes home for a retry, also when a position asked for before it comes later', async () => {
      const { settings, searched } = serveFailingSettings();
      let fix: () => void = () => undefined;
      stubGeolocation({
        getCurrentPosition: (success) => {
          fix = () => success({ coords: { latitude: 38.5, longitude: 27.2 } } as GeolocationPosition);
        },
      });
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await screen.findByText(failure);
      act(() => fix());
      await waitFor(() => expect(searched).toEqual(['38.5,27.2']));
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Use my location' }));

      settings.fail = false;
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(searched).toEqual(['38.5,27.2', '38.4237,27.1428']));
      act(() => fix());

      expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
      expect(screen.getByRole('button', { name: 'Use my location' })).not.toHaveAttribute('aria-disabled', 'true');
      expect(searched).toHaveLength(2);
    });

    it('goes to a position asked for before the retry when the home fails again', async () => {
      const { settings, searched } = serveFailingSettings();
      let fix: (latitude: number) => void = () => undefined;
      stubGeolocation({
        getCurrentPosition: (success) => {
          fix = (latitude) => success({ coords: { latitude, longitude: 27.2 } } as GeolocationPosition);
        },
      });
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await screen.findByText(failure);
      act(() => fix(38.5));
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Use my location' }));
      const before = settings.requests;
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(settings.requests).toBe(before + 1));
      await act(() => wait(50));

      act(() => fix(38.6));

      await waitFor(() => expect(searched).toEqual(['38.5,27.2', '38.6,27.2']));
    });

    it('does not bring back a position asked for before a point the user picked', async () => {
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, () => new HttpResponse(null, { status: 500 })),
        http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      );
      let fix: () => void = () => undefined;
      stubGeolocation({
        getCurrentPosition: (success) => {
          fix = () => success({ coords: { latitude: 38.5, longitude: 27.2 } } as GeolocationPosition);
        },
      });
      const { router } = renderWithProviders(<MapPage />, { initialEntries: ['/map?lat=38.42&lng=27.14'] });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Use my location' }));
      await user.click(screen.getByRole('button', { name: 'stub-pick-center' }));
      await act(() => router.navigate('/map?smartReturn=1'));

      act(() => fix());

      expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');
    });

    it('starts at the position when Smart Return began before it came and the home cannot be read', async () => {
      const { searched } = serveFailingSettings();
      let fix: () => void = () => undefined;
      stubGeolocation({
        getCurrentPosition: (success) => {
          fix = () => success({ coords: { latitude: 38.5, longitude: 27.2 } } as GeolocationPosition);
        },
      });
      const { router } = renderWithProviders(<MapPage />, { initialEntries: ['/map'] });
      await act(() => router.navigate('/map?smartReturn=1'));
      act(() => fix());

      expect(await screen.findByText(failure)).toBeInTheDocument();
      await waitFor(() => expect(searched).toEqual(['38.5,27.2']));
    });

    it('still starts at the position when a retry fails, also when the position came while it ran', async () => {
      const { searched } = serveFailingSettings();
      let fix: () => void = () => undefined;
      stubGeolocation({
        getCurrentPosition: (success) => {
          fix = () => success({ coords: { latitude: 38.5, longitude: 27.2 } } as GeolocationPosition);
        },
      });
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await screen.findByText(failure);

      await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
      act(() => fix());

      await waitFor(() => expect(searched).toEqual(['38.5,27.2']));
      expect(screen.getByText(failure)).toBeInTheDocument();
    });

    describe.each([
      ['a phone', 390, 844],
      ['a desktop', 1280, 800],
    ])('after a retry by keyboard on %s', (_, width, height) => {
      let size: ReturnType<typeof stubWindowSize>;
      beforeEach(() => {
        size = stubWindowSize(width, height);
      });
      afterEach(() => size.restore());

      it.each([
        ['the home', smartReturnSettings, 'Showing parking near your saved home.'],
        [
          'the way to set it up',
          { ...smartReturnSettings, homeLatitude: null, homeLongitude: null },
          'Set up Smart Return in Profile to search near your saved home.',
        ],
      ])('moves the focus to the notice about %s', async (__, answer, said) => {
        serveFailingSettings();
        renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
        await screen.findByText(failure);
        server.use(http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(answer)));

        screen.getByRole('button', { name: 'Try again' }).focus();
        await userEvent.setup().keyboard('{Enter}');

        const notice = await screen.findByText(said);
        await waitFor(() => expect(notice.parentElement).toHaveFocus());
      });
    });

    it('leaves the focus where it is when the button did not have it any more', async () => {
      serveFailingSettings();
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await screen.findByText(failure);
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, async () => {
          await held;
          return HttpResponse.json(smartReturnSettings);
        }),
      );
      const retry = screen.getByRole('button', { name: 'Try again' });
      await userEvent.setup().click(retry);
      act(() => retry.blur());

      answer();

      await screen.findByText('Showing parking near your saved home.');
      await act(() => wait(30));
      expect(document.body).toHaveFocus();
    });

    it('leaves the focus where the user puts it between the button and the notice', async () => {
      const { settings } = serveFailingSettings();
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.get(`${API_BASE}/users/me/preferences`, async () => {
          await held;
          return HttpResponse.json({ preferredRadiusMeters: 2500, notificationsEnabled: true, preferredLocale: 'en' });
        }),
      );
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await screen.findByText(failure);
      settings.fail = false;
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.queryByText(failure)).not.toBeInTheDocument());
      expect(document.body).toHaveFocus();
      const search = screen.getByLabelText('Search location');
      await user.click(search);

      answer();

      await screen.findByText('Showing parking near your saved home.');
      await act(() => wait(30));
      expect(search).toHaveFocus();
    });

    it('says so, starts at the position, and searches around the home after a retry', async () => {
      const { settings, searched } = serveFailingSettings();
      stubGeolocation({
        getCurrentPosition: (success) =>
          success({ coords: { latitude: 38.5, longitude: 27.2 } } as GeolocationPosition),
      });
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });

      expect(await screen.findByText(failure)).toBeInTheDocument();
      await waitFor(() => expect(searched).toEqual(['38.5,27.2']));

      settings.fail = false;
      await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));

      expect(await screen.findByText('Showing parking near your saved home.')).toBeInTheDocument();
      expect(screen.queryByText(failure)).not.toBeInTheDocument();
      await waitFor(() => expect(searched).toEqual(['38.5,27.2', '38.4237,27.1428']));
      expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
    });

    it('starts at the default centre without a position, and keeps the notice while a retry fails', async () => {
      const { settings, searched } = serveFailingSettings();
      stubGeolocation({
        getCurrentPosition: (_success, error) =>
          error?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError),
      });
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });

      expect(await screen.findByText(/Location permission was not granted, so parking around/)).toBeInTheDocument();
      await waitFor(() => expect(searched).toEqual(['38.4237,27.1428']));

      const retry = screen.getByRole('button', { name: 'Try again' });
      await userEvent.setup().click(retry);
      await waitFor(() => expect(settings.requests).toBe(2));

      expect(screen.getByText(failure)).toBeInTheDocument();
      expect(retry).toBeInTheDocument();
    });

    it('goes home with a retry pressed after "Use my location"', async () => {
      const { settings, searched } = serveFailingSettings();
      let latitude = 38.5;
      stubGeolocation({
        getCurrentPosition: (success) =>
          success({ coords: { latitude, longitude: 27.2 } } as GeolocationPosition),
      });
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      const user = userEvent.setup();
      await screen.findByText(failure);
      latitude = 38.6;
      await user.click(screen.getByRole('button', { name: 'Use my location' }));
      await waitFor(() => expect(searched).toEqual(['38.5,27.2', '38.6,27.2']));

      settings.fail = false;
      await user.click(screen.getByRole('button', { name: 'Try again' }));

      await waitFor(() => expect(searched).toEqual(['38.5,27.2', '38.6,27.2', '38.4237,27.1428']));
    });

    it('leaves a place the user chose alone when the settings come later by themselves', async () => {
      const { settings, searched } = serveFailingSettings();
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      expect(await screen.findByText(failure)).toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole('button', { name: 'stub-pick-center' }));
      await waitFor(() => expect(searched).toEqual(['41.5,29.5']));
      // The search is no longer about the home.
      expect(screen.queryByText(failure)).not.toBeInTheDocument();

      settings.fail = false;
      await act(async () => {
        await runtime.queryClient.refetchQueries({ queryKey: meKeys.smartReturn() });
        await wait(50);
      });

      expect(searched).toEqual(['41.5,29.5']);
      expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');
    });

    it('says nothing about a position that fails once the map is at the home', async () => {
      const { settings, searched } = serveFailingSettings();
      let refuse: () => void = () => undefined;
      stubGeolocation({
        getCurrentPosition: (_success, error) => {
          refuse = () => error?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError);
        },
      });
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await screen.findByText(failure);
      settings.fail = false;
      await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(searched).toEqual(['38.4237,27.1428']));

      act(() => refuse());

      expect(screen.getByRole('button', { name: 'Use my location' })).not.toHaveAttribute('aria-disabled', 'true');
      expect(screen.queryByText(/Location permission was not granted/)).not.toBeInTheDocument();
      expect(screen.getByText('Near your saved home area')).toBeInTheDocument();
    });

    it('goes home when the settings come by themselves after the page has started without them', async () => {
      const { settings, searched } = serveFailingSettings();
      stubGeolocation({
        getCurrentPosition: (success) =>
          success({ coords: { latitude: 38.5, longitude: 27.2 } } as GeolocationPosition),
      });
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await waitFor(() => expect(searched).toEqual(['38.5,27.2']));

      settings.fail = false;
      await act(async () => {
        await runtime.queryClient.refetchQueries({ queryKey: meKeys.smartReturn() });
      });

      await waitFor(() => expect(searched).toEqual(['38.5,27.2', '38.4237,27.1428']));
    });
  });

  // A reload, or Back from a detail page, opens the map the URL describes also in this mode (E2E-WB-41).
  describe('Smart Return map with a search in the URL (WM-3)', () => {
    async function openedAt(url: string) {
      const searched: string[] = [];
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturnSettings)),
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
          searched.push(new URL(request.url).search);
          return HttpResponse.json([spot]);
        }),
      );
      renderWithProviders(<MapPage />, { initialEntries: [url] });
      await waitFor(() =>
        expect(runtime.queryClient.getQueryData(meKeys.smartReturn())).toMatchObject({ homeLatitude: 38.4237 }),
      );
      await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));
      return searched;
    }

    it('stays at the place in the URL', async () => {
      const searched = await openedAt('/map?smartReturn=1&lat=38.46&lng=27.1&place=Bornova');

      expect(searched).toEqual(['?lat=38.46&lng=27.1']);
      expect(screen.getByTestId('map-center')).toHaveTextContent('38.46,27.1');
      expect(screen.getByText('Near Bornova')).toBeInTheDocument();
    });

    it('searches around the saved home with the radius and the limit in the URL', async () => {
      const searched = await openedAt('/map?smartReturn=1&radius=2500&limit=7');

      expect(searched).toEqual(['?lat=38.4237&lng=27.1428&radius=2500&limit=7']);
    });

    it('takes the single hit of a search typed before the saved home was known, which comes after it', async () => {
      const searched: string[] = [];
      const answers = { home: () => undefined as void, place: () => undefined as void };
      const home = new Promise<void>((resolve) => (answers.home = resolve));
      const hit = new Promise<void>((resolve) => (answers.place = resolve));
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, async () => {
          await home;
          return HttpResponse.json(smartReturnSettings);
        }),
        http.get(GEOCODING_URL, async () => {
          await hit;
          return HttpResponse.json({ results: [valiItems[0]] });
        }),
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
          searched.push(new URL(request.url).search);
          return HttpResponse.json([spot]);
        }),
      );
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await userEvent.setup().type(await screen.findByLabelText('Search location'), 'vali{Enter}');
      answers.home();
      await waitFor(() => expect(searched).toHaveLength(1));
      expect(searched[0]).toContain('lat=38.4237&lng=27.1428');

      answers.place();

      await waitFor(() => expect(searched).toHaveLength(2));
      expect(searched[1]).toBe('?lat=38.46&lng=27.1');
      expect(screen.getByTestId('map-center')).toHaveTextContent('38.46,27.1');
    });

    it('stays at a point the user picked before the saved home was known', async () => {
      const searched: string[] = [];
      let answerSettings: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answerSettings = resolve;
      });
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, async () => {
          await held;
          return HttpResponse.json(smartReturnSettings);
        }),
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
          searched.push(new URL(request.url).search);
          return HttpResponse.json([spot]);
        }),
      );
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await userEvent.setup().click(await screen.findByRole('button', { name: 'stub-pick-center' }));
      await waitFor(() => expect(searched).toHaveLength(1));

      answerSettings();
      await waitFor(() => expect(runtime.queryClient.getQueryData(meKeys.smartReturn())).toBeDefined());
      await act(() => wait(50));

      expect(searched).toEqual(['?lat=41.5&lng=29.5']);
      expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');
    });
  });

  const aroundTheCentre = 'parking around the Izmir city centre is shown. You can search elsewhere.';
  it.each([
    ['refused', { code: 1 }, `Location permission was not granted, so ${aroundTheCentre}`],
    ['not found', { code: 2 }, `We could not determine your location, so ${aroundTheCentre}`],
    ['too slow', { code: 3 }, `We could not determine your location, so ${aroundTheCentre}`],
  ])('searches around the default centre, and says so, when the position is %s', async (_, failure, message) => {
    const searched: string[] = [];
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        const query = new URL(request.url).searchParams;
        searched.push(`${query.get('lat')},${query.get('lng')}`);
        return HttpResponse.json([spot]);
      }),
    );
    stubGeolocation({
      getCurrentPosition: (_success, error) =>
        error?.({
          ...failure,
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
        } as GeolocationPositionError),
    });

    renderWithProviders(<MapPage />);

    expect(await screen.findByText(message)).toBeInTheDocument();
    // The page's own search stays quiet: the results wait in the collapsed sheet (B1 of #1012).
    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();
    expect(searched).toEqual(['38.4237,27.1428']);
    expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
    expect(screen.getByText('Near the Izmir city centre')).toBeInTheDocument();
    // Manual search is still available.
    const user = userEvent.setup();
    await openSearchOptions(user);
    expect(screen.getByRole('button', { name: 'Search nearby' })).toBeInTheDocument();
  });

  it('says so in Turkish', async () => {
    await withLocale('tr');
    try {
      server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
      stubGeolocation(undefined);
      renderWithProviders(<MapPage />);

      expect(
        await screen.findByText(
          'Bu tarayıcıda konum hizmeti yok; İzmir şehir merkezi çevresindeki park yerleri gösteriliyor. Başka bir yerde de arayabilirsiniz.',
        ),
      ).toBeInTheDocument();
      expect(await screen.findByText('İzmir şehir merkezinin yakını')).toBeInTheDocument();
    } finally {
      await withLocale('en');
    }
  });

  it.each([
    [
      'chooses a place',
      async (user: ReturnType<typeof userEvent.setup>) => {
        await user.type(screen.getByLabelText('Search location'), 'vali');
        await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));
      },
      'Near Vali Nevzat Ayaz Lisesi',
    ],
    [
      'taps the map',
      (user: ReturnType<typeof userEvent.setup>) =>
        user.click(screen.getByRole('button', { name: 'stub-pick-center' })),
      'Near selected map point',
    ],
  ])('takes the notice about the default centre away once the user %s (WM-1)', async (_, searchElsewhere, line) => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })),
    );
    stubGeolocation({
      getCurrentPosition: (_success, error) =>
        error?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError),
    });
    renderWithProviders(<MapPage />);
    const notice = `Location permission was not granted, so ${aroundTheCentre}`;
    expect(await screen.findByText(notice)).toBeInTheDocument();

    await searchElsewhere(userEvent.setup());

    expect(await screen.findByText(line)).toBeInTheDocument();
    expect(screen.queryByText(notice)).not.toBeInTheDocument();
  });

  it('leaves a search the user already made where it is when the position fails afterwards', async () => {
    const searched: string[] = [];
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        searched.push(new URL(request.url).searchParams.get('lat') ?? '');
        return HttpResponse.json([]);
      }),
    );
    let fail: () => void = () => undefined;
    stubGeolocation({
      getCurrentPosition: (_success, error) => {
        fail = () => error?.({ code: 2, PERMISSION_DENIED: 1 } as GeolocationPositionError);
      },
    });
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
    await waitFor(() => expect(searched).toEqual(['41.5']));

    act(() => fail());

    // The position is no longer what the page waits for: no notice about it, and the button is back.
    expect(screen.getByRole('button', { name: 'Use my location' })).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText(/We could not determine your location/)).not.toBeInTheDocument();
    expect(searched).toEqual(['41.5']);
    expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');
  });

  it('takes the map and its markers back once a style that failed loads after a retry', async () => {
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])));
    renderWithProviders(<MapPage />, { initialEntries: ['/map?lat=41.5&lng=29.5'] });
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));

    await user.click(screen.getByRole('button', { name: 'stub-style-failed' }));
    expect(await screen.findByTestId('map-page-map-unavailable')).toBeInTheDocument();
    expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('0');

    await user.click(screen.getByRole('button', { name: 'stub-style-recovered' }));
    expect(screen.queryByTestId('map-page-map-unavailable')).not.toBeInTheDocument();
    expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1');
  });

  it('fills the coordinate fields when a location is picked on the map', async () => {
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
    await openSearchOptions(user);

    expect(screen.getByLabelText('Latitude')).toHaveValue('41.5');
    expect(screen.getByLabelText('Longitude')).toHaveValue('29.5');
  });

  it('searches nearby spots using the picked center', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
    await openSearchOptions(user);
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    const cardLink = await screen.findByRole('link', { name: 'Stub Address 7' });
    expect(cardLink).toBeInTheDocument();
    expect(cardLink).toHaveAttribute('href', `/spots/${spot.id}`);
  });

  it('renders the mobile bottom sheet discovery surface with vehicle compatibility', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();
    await openSearchOptions(user);
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    expect(await screen.findByRole('region', { name: 'Search results' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Search results, half/ })).toBeInTheDocument();
    expect(await screen.findByText('Fits your vehicle')).toBeInTheDocument();
  });

  it('shows an empty state when no spots are found', async () => {
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
    await openSearchOptions(user);
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    // "No spots nearby" appears in both the bottom-sheet peek summary and the
    // empty-state body, so assert the empty-state description is present too.
    expect(await screen.findByText(/No spots found in this area/)).toBeInTheDocument();
    expect(screen.getAllByText('No spots nearby').length).toBeGreaterThanOrEqual(1);
  });

  it('does not call geocoding for queries shorter than 3 characters', async () => {
    let geocodeCalls = 0;
    server.use(
      http.get(GEOCODING_URL, () => {
        geocodeCalls += 1;
        return HttpResponse.json({ results: valiItems });
      }),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Search location'), 'va');
    await wait(AUTOCOMPLETE_DEBOUNCE_MS + 150);

    expect(geocodeCalls).toBe(0);
    expect(screen.queryByText('Vali Nevzat Ayaz Lisesi')).not.toBeInTheDocument();
  });

  it('shows debounced typeahead suggestions after typing 3+ characters', async () => {
    server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })));

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Search location'), 'vali');
    // Loading state appears before the debounce fires.
    expect(screen.getByText('Searching…')).toBeInTheDocument();

    expect(await screen.findByText('Vali Nevzat Ayaz Lisesi')).toBeInTheDocument();
    expect(screen.getByText('Vali Konağı Caddesi')).toBeInTheDocument();
  });

  it('lists suggestions near the map first and drops a repeated one (#811)', async () => {
    let requestedLimit: string | null = null;
    server.use(
      http.get(GEOCODING_URL, ({ request }) => {
        requestedLimit = new URL(request.url).searchParams.get('limit');
        return HttpResponse.json({
          results: [
            geocodeResult({ id: 'sivas', primary: 'Konak', secondary: 'Yıldızeli, Sivas', lat: 39.86, lng: 36.6 }),
            geocodeResult({ id: 'way-1' }),
            geocodeResult({ id: 'izmir', primary: 'Konak', secondary: 'İzmir', lat: 38.4189, lng: 27.1287 }),
            // The same pier again, as another provider object a few metres away.
            geocodeResult({ id: 'node-2', lat: 38.4202, lng: 27.1402 }),
          ],
        });
      }),
    );

    // The map opens over İzmir (the default centre) before any search.
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Search location'), 'Konak');
    await screen.findByText('Yıldızeli, Sivas');

    const options = screen.getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual(['Konak PierKonak, İzmir', 'Konakİzmir', 'KonakYıldızeli, Sivas']);
    // More candidates than it lists, so places near the map can make the list.
    expect(requestedLimit).toBe('10');
  });

  it('sends the map centre so the geocoder prefers places near it (#811)', async () => {
    let requested: URLSearchParams | null = null;
    server.use(
      http.get(GEOCODING_URL, ({ request }) => {
        requested = new URL(request.url).searchParams;
        return HttpResponse.json({ results: [geocodeResult()] });
      }),
    );

    // The map opens over İzmir (the default centre, 38.4237, 27.1428).
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Search location'), 'Konak');
    await screen.findByText('Konak Pier');

    // Rounded to about 10 km: the server needs no finer location to prefer the area.
    expect(requested!.get('lat')).toBe('38.4');
    expect(requested!.get('lng')).toBe('27.1');
  });

  it('prefers the area the user panned the map to (#811)', async () => {
    let requested: URLSearchParams | null = null;
    server.use(
      http.get(GEOCODING_URL, ({ request }) => {
        requested = new URL(request.url).searchParams;
        return HttpResponse.json({ results: [geocodeResult()] });
      }),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    // The map opens over İzmir; the user pans it to Ankara without moving the search centre.
    await user.click(await screen.findByRole('button', { name: 'stub-pan-to-ankara' }));

    await user.type(screen.getByLabelText('Search location'), 'Kızılay');
    await screen.findByText('Konak Pier');

    expect(requested!.get('lat')).toBe('39.9');
    expect(requested!.get('lng')).toBe('32.9');
    // Panning looks around; it does not move the parking search.
    expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
  });

  it('shows "No places found" when the typeahead returns nothing', async () => {
    server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: [] })));

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Search location'), 'zzqqww');

    expect(await screen.findByText('No places found')).toBeInTheDocument();
  });

  it('shows a friendly error when typeahead geocoding fails', async () => {
    server.use(http.get(GEOCODING_URL, () => HttpResponse.error()));

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Search location'), 'vali');

    expect(await screen.findByText('Could not load suggestions')).toBeInTheDocument();
  });

  it('selecting a suggestion runs the parking nearby search at its coordinates', async () => {
    let nearbyUrl: URL | undefined;
    server.use(
      http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })),
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        nearbyUrl = new URL(request.url);
        return HttpResponse.json([spot]);
      }),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Search location'), 'vali');
    await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));

    const cardLink = await screen.findByRole('link', { name: 'Stub Address 7' });
    expect(cardLink).toHaveAttribute('href', `/spots/${spot.id}`);
    expect(nearbyUrl?.searchParams.get('lat')).toBe('38.46');
    expect(nearbyUrl?.searchParams.get('lng')).toBe('27.1');
    // The label names the place that was picked, as the search field does.
    expect(screen.getByText('Near Vali Nevzat Ayaz Lisesi')).toBeInTheDocument();
  });

  it('supports keyboard navigation (ArrowDown + Enter selects a suggestion)', async () => {
    let nearbyUrl: URL | undefined;
    server.use(
      http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })),
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        nearbyUrl = new URL(request.url);
        return HttpResponse.json([spot]);
      }),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Search location'), 'vali');
    await screen.findByText('Vali Nevzat Ayaz Lisesi');
    await user.keyboard('{ArrowDown}{Enter}');

    const cardLink = await screen.findByRole('link', { name: 'Stub Address 7' });
    expect(cardLink).toBeInTheDocument();
    expect(nearbyUrl?.searchParams.get('lat')).toBe('38.46');
    expect(screen.getByLabelText('Search location')).toHaveValue('Vali Nevzat Ayaz Lisesi');
  });

  it('closes the suggestions dropdown on Escape', async () => {
    server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })));

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Search location'), 'vali');
    expect(await screen.findByText('Vali Nevzat Ayaz Lisesi')).toBeInTheDocument();

    await user.keyboard('{Escape}');

    expect(screen.queryByText('Vali Nevzat Ayaz Lisesi')).not.toBeInTheDocument();
  });

  it('ignores stale typeahead responses when the query changes', async () => {
    server.use(
      http.get(GEOCODING_URL, async ({ request }) => {
        const q = new URL(request.url).searchParams.get('q');
        if (q === 'vali') {
          await delay(400);
          return HttpResponse.json({ results: [geocodeResult({ id: '99', primary: 'Stale Vali Result' })] });
        }
        return HttpResponse.json({ results: [geocodeResult({ id: '100', primary: 'Fresh Valide Result' })] });
      }),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    const input = screen.getByLabelText('Search location');
    await user.type(input, 'vali');
    // Let the debounce fire so the slow "vali" request is genuinely in-flight.
    await wait(AUTOCOMPLETE_DEBOUNCE_MS + 80);
    await user.type(input, 'de'); // -> "valide" aborts the in-flight "vali" request

    expect(await screen.findByText('Fresh Valide Result')).toBeInTheDocument();
    // Give the slow "vali" response time to (not) arrive.
    await wait(500);
    expect(screen.queryByText('Stale Vali Result')).not.toBeInTheDocument();
  });

  it('runs geocode-on-submit when Enter is pressed with no suggestion highlighted', async () => {
    let nearbyUrl: URL | undefined;
    server.use(
      http.get(GEOCODING_URL, () => HttpResponse.json({ results: [geocodeResult()] })),
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        nearbyUrl = new URL(request.url);
        return HttpResponse.json([spot]);
      }),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    // Submitting with no highlighted suggestion runs the geocode-on-submit path
    // (single match auto-selects). fireEvent.submit mirrors the Enter key here
    // because jsdom does not perform implicit form submission.
    await user.type(screen.getByLabelText('Search location'), 'Konak Pier');
    fireEvent.submit(screen.getByRole('search'));

    const cardLink = await screen.findByRole('link', { name: 'Stub Address 7' });
    expect(cardLink).toBeInTheDocument();
    expect(nearbyUrl?.searchParams.get('lat')).toBe('38.42');
  });

  it('still supports advanced manual coordinates', async () => {
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])));

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '41.0');
    await user.type(screen.getByLabelText('Longitude'), '29.0');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    expect(await screen.findByRole('link', { name: 'Stub Address 7' })).toBeInTheDocument();
  });

  // What parking-service takes for a field that is left out.
  it('shows in the empty fields what a search takes for them', async () => {
    renderWithProviders(<MapPage />);
    await openSearchOptions(userEvent.setup());

    expect(screen.getByLabelText(ENGLISH_FORM.radius)).toHaveAttribute('placeholder', '1000');
    expect(screen.getByLabelText('Maximum number of results')).toHaveAttribute('placeholder', '10');
  });

  it('explains refused advanced coordinates in the interface language', async () => {
    await withLocale('tr');
    try {
      renderWithProviders(<MapPage />);
      const user = userEvent.setup();

      await user.click(screen.getByRole('button', { name: 'Arama seçenekleri' }));
      await user.type(screen.getByLabelText('Enlem'), '38,4,2');
      await user.type(screen.getByLabelText('Boylam'), '190');
      await user.type(screen.getByLabelText('Arama yarıçapı (metre)'), '60000');
      await user.click(screen.getByRole('button', { name: 'Yakında ara' }));

      expect(
        await screen.findByText('Enlem: ondalık için nokta kullanarak bir sayı girin, örneğin 38.42.'),
      ).toBeInTheDocument();
      expect(screen.getByText('Boylam: en fazla 180 olabilir.')).toBeInTheDocument();
      expect(
        screen.getByText("Arama yarıçapı (metre): 0'dan büyük ve en fazla 50000 olmalı."),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Latitude|Longitude|Radius/)).not.toBeInTheDocument();
    } finally {
      await withLocale('en');
    }
  });

  it('says an empty coordinate is required, and a coordinate that is not a number how to write it', async () => {
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Longitude'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    expect(await screen.findByText('Latitude is required.')).toBeInTheDocument();
    expect(
      screen.getByText('Longitude: enter a number with a decimal point, for example 38.42.'),
    ).toBeInTheDocument();
  });

  it('takes one decimal comma in the coordinates and the radius, as a Turkish keyboard types it', async () => {
    let nearbyUrl: URL | undefined;
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        nearbyUrl = new URL(request.url);
        return HttpResponse.json([spot]);
      }),
    );
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38,4192');
    await user.type(screen.getByLabelText('Longitude'), '27,1287');
    await user.type(screen.getByLabelText('Search radius (metres)'), '0,5');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    await waitFor(() => expect(nearbyUrl?.searchParams.get('radius')).toBe('0.5'));
    expect(nearbyUrl?.searchParams.get('lat')).toBe('38.4192');
    expect(nearbyUrl?.searchParams.get('lng')).toBe('27.1287');
  });

  it.each([
    ['0,5,1', 'Search radius (metres): enter a number.'],
    ['abc', 'Search radius (metres): enter a number.'],
    ['0,0', 'Search radius (metres): more than 0 and at most 50000.'],
  ])('refuses the radius %s', async (typed, sentence) => {
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '41.0');
    await user.type(screen.getByLabelText('Longitude'), '29.0');
    await user.type(screen.getByLabelText('Search radius (metres)'), typed);
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    expect(await screen.findByText(sentence)).toBeInTheDocument();
  });

  describe('a radius with a thousands separator', () => {
    /** Types a radius, presses search, and returns the radii the page sent. */
    async function searchWithRadius(typed: string, labels = ENGLISH_FORM) {
      const radii: (string | null)[] = [];
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
          radii.push(new URL(request.url).searchParams.get('radius'));
          return HttpResponse.json([spot]);
        }),
      );
      renderWithProviders(<MapPage />);
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: labels.options }));
      await user.type(screen.getByLabelText(labels.lat), '41.0');
      await user.type(screen.getByLabelText(labels.lng), '29.0');
      await user.type(screen.getByLabelText(labels.radius), typed);
      await user.click(screen.getByRole('button', { name: labels.search }));
      return radii;
    }

    // A pasted thousands group may hold a no-break space (U+00A0) or a narrow one (U+202F).
    it.each(['1,000', '50,000', '50.000', '1,000.5', '1.000,5', '1 000', '1\u00a0000', '1\u202f000', '1.000.000'])(
      'refuses %s, which could mean metres or thousands',
      async (typed) => {
        const radii = await searchWithRadius(typed);

        expect(
          await screen.findByText(
            'Search radius (metres): type the radius in metres without separators, for example 50000.',
          ),
        ).toBeInTheDocument();
        expect(radii).toEqual([]);
      },
    );

    it('says so in Turkish', async () => {
      await withLocale('tr');
      try {
        await searchWithRadius('50.000', TURKISH_FORM);
        expect(
          await screen.findByText(
            'Arama yarıçapı (metre): metre olarak, nokta ya da virgülle ayırmadan yazın; örneğin 50000.',
          ),
        ).toBeInTheDocument();
      } finally {
        await withLocale('en');
      }
    });

    it.each([
      ['0,5', '0.5'],
      ['1.5', '1.5'],
      ['0.125', '0.125'],
      ['50000', '50000'],
      ['1000.5', '1000.5'],
      ['1234,5', '1234.5'],
    ])('still sends %s as %s', async (typed, sent) => {
      const radii = await searchWithRadius(typed);

      await waitFor(() => expect(radii).toContain(sent));
    });
  });

  it.each([
    ['0', 'refuses', null],
    ['0.5', 'sends', '0.5'],
    ['50000', 'sends', '50000'],
    ['50001', 'refuses', null],
  ])('takes the radius the server takes: %s m %s', async (typed, _, sent) => {
    const radii: (string | null)[] = [];
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        radii.push(new URL(request.url).searchParams.get('radius'));
        return HttpResponse.json([spot]);
      }),
    );
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await openSearchOptions(user);
    const radius = screen.getByLabelText('Search radius (metres)');
    expect(radius).toHaveAttribute('inputmode', 'decimal');
    await user.type(screen.getByLabelText('Latitude'), '41.0');
    await user.type(screen.getByLabelText('Longitude'), '29.0');
    await user.type(radius, typed);
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    if (sent) {
      await waitFor(() => expect(radii).toContain(sent));
    } else {
      expect(
        await screen.findByText('Search radius (metres): more than 0 and at most 50000.'),
      ).toBeInTheDocument();
      expect(radii.filter((value) => value === typed)).toEqual([]);
    }
  });

  it('keeps the advanced form usable while the results refresh in the background', async () => {
    let answerRefresh: () => void = () => undefined;
    let requests = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, async () => {
        requests += 1;
        if (requests > 1) await new Promise<void>((resolve) => (answerRefresh = resolve));
        return HttpResponse.json([spot]);
      }),
    );
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '41.0');
    await user.type(screen.getByLabelText('Longitude'), '29.0');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
    await screen.findByRole('link', { name: 'Stub Address 7' });
    // The search closes the options; the user opens them again to change the radius.
    await openSearchOptions(user);

    const radius = screen.getByLabelText('Search radius (metres)');
    await user.click(radius);
    // What the 30 s poll does.
    void runtime.queryClient.refetchQueries({ queryKey: parkingKeys.nearbyRoot() });
    await waitFor(() => expect(requests).toBe(2));

    expect(radius).toBeEnabled();
    expect(radius).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Search nearby' })).not.toHaveAttribute('aria-disabled');
    await act(async () => {
      answerRefresh();
    });
  });

  it('fills coordinates when "Use my location" is clicked', async () => {
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
    stubGeolocation({
      getCurrentPosition: (success) =>
        success({ coords: { latitude: 38.5, longitude: 27.2 } } as GeolocationPosition),
    });

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Use my location' }));
    await openSearchOptions(user);

    expect(screen.getByLabelText('Latitude')).toHaveValue('38.5');
    expect(screen.getByLabelText('Longitude')).toHaveValue('27.2');
  });

  it('collapses the sheet to its peek so the preview never obscures it (mobile)', async () => {
    // On mobile the selected-spot preview and the results sheet share the bottom
    // band. Selecting a marker drops the sheet to its always-visible peek so the
    // two never overlap and the drag handle stays reachable just below the preview.
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])));

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
    await openSearchOptions(user);
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
    expect(await screen.findByRole('button', { name: /Search results, half/ })).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));

    // Preview is shown, and the sheet has collapsed to its peek (handle still present).
    expect(screen.getByTestId('selected-spot-preview')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();
  });

  it('hides the preview once the user expands the sheet to browse results (mobile)', async () => {
    // If the user deliberately raises the sheet (collapsed → half) to scan the
    // list, the preview must yield the bottom band rather than cover the results.
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])));

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
    await openSearchOptions(user);
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
    await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
    expect(screen.getByTestId('selected-spot-preview')).toBeInTheDocument();

    // Tapping the handle cycles collapsed → half; the preview steps aside.
    await user.click(screen.getByRole('button', { name: /Search results, collapsed/ }));
    expect(screen.queryByTestId('selected-spot-preview')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Search results, half/ })).toBeInTheDocument();
  });
});

const activeParkingSession = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  status: 'ACTIVE' as const,
  parkingSource: 'MANUAL' as const,
  startedAt: '2026-07-25T10:00:00.000Z',
  endedAt: null,
  latitude: 38.42,
  longitude: 27.14,
  estimatedFee: null,
  lastConfirmedAt: '2026-07-25T10:00:00.000Z',
  completionType: null,
};

const parkingSessionLifecycleConfig = {
  confirmAfterMs: 86_400_000,
  reminder2AfterMs: 172_800_000,
  autoCompleteAfterMs: 259_200_000,
  confirmAfter: 'PT24H',
  reminder2After: 'PT48H',
  autoCompleteAfter: 'PT72H',
  remindersEnabled: true,
  autoCompleteEnabled: true,
};

describe('MapPage Parking Session (ACTIVE restore)', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    server.use(http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])));
    server.use(
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json(parkingSessionLifecycleConfig),
      ),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );
    stubGeolocation(UNANSWERED_GEOLOCATION);
  });

  it('does not fetch or render an active session for unauthenticated users', async () => {
    resetAuth(runtime);
    let activeFetched = false;
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => {
        activeFetched = true;
        return HttpResponse.json(activeParkingSession);
      }),
    );

    renderWithProviders(<MapPage />);
    await screen.findByTestId('map-center');
    await wait(50);

    expect(activeFetched).toBe(false);
    expect(screen.queryByTestId('active-parking-session-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stub-parked-car')).not.toBeInTheDocument();
  });

  it('renders neither card nor marker when active session is 204/null', async () => {
    renderWithProviders(<MapPage />);
    await screen.findByTestId('map-center');
    await wait(50);

    expect(screen.queryByTestId('active-parking-session-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stub-parked-car')).not.toBeInTheDocument();
  });

  it('restores the Active card and parked-car marker from GET active', async () => {
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => HttpResponse.json(activeParkingSession)),
    );

    renderWithProviders(<MapPage />);

    expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();
    expect(screen.getByTestId('stub-parked-car')).toHaveAttribute('data-lat', '38.42');
    expect(screen.getByTestId('stub-parked-car')).toHaveAttribute('data-lng', '27.14');
    expect(screen.getByText('Saved by you')).toBeInTheDocument();
  });

  it('does not flash Active UI while the active query is still pending', async () => {
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, async () => {
        await delay(250);
        return HttpResponse.json(activeParkingSession);
      }),
    );

    renderWithProviders(<MapPage />);
    await screen.findByTestId('map-center');

    expect(screen.queryByTestId('active-parking-session-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stub-parked-car')).not.toBeInTheDocument();

    expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();
  });

  it('shares map-focus between card CTA, marker click, and recenter control', async () => {
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => HttpResponse.json(activeParkingSession)),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await screen.findByTestId('active-parking-session-card');
    expect(screen.getByTestId('stub-parked-car')).toHaveAttribute('data-selected', 'false');

    await user.click(screen.getByTestId('active-parking-find-my-car'));
    expect(screen.getByTestId('stub-parked-car')).toHaveAttribute('data-selected', 'true');

    // Clear emphasis via spot selection, then re-focus from marker.
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])));
    await user.click(screen.getByRole('button', { name: 'stub-pick-center' }));
    await openSearchOptions(user);
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
    await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
    expect(screen.getByTestId('stub-parked-car')).toHaveAttribute('data-selected', 'false');

    await user.click(screen.getByRole('button', { name: 'stub-select-parked-car' }));
    expect(screen.getByTestId('stub-parked-car')).toHaveAttribute('data-selected', 'true');

    await user.click(screen.getByRole('button', { name: 'stub-select-first-spot' }));
    expect(screen.getByTestId('stub-parked-car')).toHaveAttribute('data-selected', 'false');
    await user.click(screen.getByRole('button', { name: 'stub-recenter-parked-car' }));
    expect(screen.getByTestId('stub-parked-car')).toHaveAttribute('data-selected', 'true');
  });

  it('takes the driver to the car while the question after 24 hours is open', async () => {
    const parkedAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () =>
        HttpResponse.json({ ...activeParkingSession, startedAt: parkedAt, lastConfirmedAt: parkedAt }),
      ),
    );
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    expect(await screen.findByTestId('active-parking-stale-confirm')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'stub-recenter-parked-car' }));

    expect(screen.getByTestId('stub-parked-car')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('stub-parked-car-focus')).toHaveTextContent('38.42,27.14');
    expect(screen.getByTestId('active-parking-stale-confirm')).toBeInTheDocument();
  });

  it('does not open Spot Detail from the parked-car marker', async () => {
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => HttpResponse.json(activeParkingSession)),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await screen.findByTestId('active-parking-session-card');
    await user.click(screen.getByRole('button', { name: 'stub-select-parked-car' }));

    expect(screen.queryByRole('link', { name: /view spot details/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('active-parking-session-card')).toBeInTheDocument();
  });

  it('renders COMMUNITY source label for claim-originated sessions', async () => {
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () =>
        HttpResponse.json({ ...activeParkingSession, parkingSource: 'COMMUNITY' }),
      ),
    );

    renderWithProviders(<MapPage />);
    expect(await screen.findByTestId('active-parking-source')).toHaveTextContent(
      'From a claimed spot',
    );
  });

  it('coexists with SelectedSpotPreview when a nearby spot is also selected', async () => {
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => HttpResponse.json(activeParkingSession)),
    );
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])));

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
    await openSearchOptions(user);
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
    await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));

    expect(screen.getByTestId('active-parking-session-card')).toBeInTheDocument();
    expect(screen.getByTestId('selected-spot-preview')).toBeInTheDocument();
  });

  it('clears the Active card after logout without retaining precise coordinates', async () => {
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => HttpResponse.json(activeParkingSession)),
    );

    const { queryClient } = renderWithProviders(<MapPage />);
    expect(await screen.findByTestId('stub-parked-car')).toBeInTheDocument();

    act(() => {
      resetAuth(runtime);
    });
    // Production mounts SessionQueryCacheSync; mirror logout teardown here.
    await clearUserSessionQueries(queryClient);

    await waitFor(() => {
      expect(screen.queryByTestId('active-parking-session-card')).not.toBeInTheDocument();
      expect(screen.queryByTestId('stub-parked-car')).not.toBeInTheDocument();
    });
  });

  describe('and the phone sheet, which the first position opens (LK-4)', () => {
    const FOUND = { coords: { latitude: 38.5, longitude: 27.2, accuracy: 10 } } as GeolocationPosition;
    const sheet = (state: string) => screen.findByRole('button', { name: new RegExp(`Search results, ${state}`) });

    /** The page with the record's answer and the position held back, for the test to give. */
    async function openPage(record: typeof activeParkingSession | null) {
      const position = { found: () => undefined as void, refused: () => undefined as void };
      const answer = { record: () => undefined as void };
      const held = new Promise<void>((resolve) => {
        answer.record = resolve;
      });
      stubGeolocation({
        getCurrentPosition: (success, error) => {
          position.found = () => act(() => success(FOUND));
          position.refused = () => act(() => error?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError));
        },
      });
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
        http.get(`${API_BASE}/parking/sessions/active`, async () => {
          await held;
          return record ? HttpResponse.json(record) : new HttpResponse(null, { status: 204 });
        }),
      );
      renderWithProviders(<MapPage />);
      await sheet('collapsed');
      return {
        findPosition: () => position.found(),
        refusePosition: () => position.refused(),
        answerRecord: () => answer.record(),
      };
    }

    it('stays down over a running record, whose card shows', async () => {
      const { answerRecord, findPosition } = await openPage(activeParkingSession);
      answerRecord();
      expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();

      findPosition();
      await expectSettledMapSheetSummary(/No/);
      expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2');
      expect(await sheet('collapsed')).toBeInTheDocument();
      expect(screen.getByTestId('active-parking-session-card')).toBeInTheDocument();
    });

    it('goes down again for a record that is known after the position', async () => {
      const { answerRecord, findPosition } = await openPage(activeParkingSession);
      findPosition();
      expect(await sheet('half')).toBeInTheDocument();

      answerRecord();
      expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();
      expect(await sheet('collapsed')).toBeInTheDocument();
    });

    it('stays where the user put it when the record comes', async () => {
      const { answerRecord, findPosition } = await openPage(activeParkingSession);
      const user = userEvent.setup();
      findPosition();
      await user.click(await sheet('half'));
      expect(await sheet('expanded')).toBeInTheDocument();

      answerRecord();
      expect(await screen.findByTestId('stub-parked-car')).toBeInTheDocument();
      expect(await sheet('expanded')).toBeInTheDocument();
    });

    it('stays open for a position the user asked for when the record comes', async () => {
      const { answerRecord, findPosition, refusePosition } = await openPage(activeParkingSession);
      refusePosition();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Use my location' }));
      findPosition();
      expect(await sheet('half')).toBeInTheDocument();

      answerRecord();
      expect(await screen.findByTestId('stub-parked-car')).toBeInTheDocument();
      expect(await sheet('half')).toBeInTheDocument();
    });

    it("stays open for the results of the user's own search when the record comes", async () => {
      const { answerRecord, findPosition } = await openPage(activeParkingSession);
      const user = userEvent.setup();
      findPosition();
      await sheet('half');
      await openSearchOptions(user);
      await user.click(screen.getByRole('button', { name: 'Search nearby' }));

      answerRecord();
      expect(await screen.findByTestId('stub-parked-car')).toBeInTheDocument();
      expect(await sheet('half')).toBeInTheDocument();
    });

    it.each(['before', 'after'])('stays open without a record, known %s the position, also when one starts later', async (order) => {
      const { answerRecord, findPosition } = await openPage(null);
      const [first, second] = order === 'before' ? [answerRecord, findPosition] : [findPosition, answerRecord];
      first();
      await wait(50);
      second();
      expect(await sheet('half')).toBeInTheDocument();
      await waitFor(() => expect(runtime.queryClient.getQueryData(parkingKeys.activeSession())).toBeNull());

      // Started elsewhere, on another device of theirs: the results they look at stay.
      act(() => runtime.queryClient.setQueryData(parkingKeys.activeSession(), activeParkingSession));
      expect(await screen.findByTestId('stub-parked-car')).toBeInTheDocument();
      expect(await sheet('half')).toBeInTheDocument();
    });
  });

  it('keeps the Active card when coordinates are unusable and hides Park Here', async () => {
    const coords = await import('@/components/map/parkedCarCoords');
    const spy = vi.spyOn(coords, 'isUsableParkedCoordinate').mockReturnValue(false);
    try {
      server.use(
        http.get(`${API_BASE}/parking/sessions/active`, () => HttpResponse.json(activeParkingSession)),
      );

      renderWithProviders(<MapPage />);
      expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();
      expect(screen.queryByTestId('stub-parked-car')).not.toBeInTheDocument();
      expect(screen.queryByTestId('park-here-start')).not.toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('MapPage Parking Session (Park Here)', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    server.use(http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])));
    server.use(
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json(parkingSessionLifecycleConfig),
      ),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );
    // No position on mount keeps the mobile sheet collapsed so the
    // bottom Parking Session stack (Park Here / Active card) stays visible.
    stubGeolocation(UNANSWERED_GEOLOCATION);
    vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showInfo').mockImplementation(() => undefined);
  });

  /** Park Here acquires location on click — enable GPS only for the start action. */
  function stubParkHereLocation(
    coords: { latitude: number; longitude: number } = { latitude: 38.42, longitude: 27.14 },
  ) {
    stubGeolocation({
      getCurrentPosition: (success) =>
        success({ coords } as GeolocationPosition),
    });
  }

  it('does not show Park Here for guests', async () => {
    resetAuth(runtime);
    renderWithProviders(<MapPage />);
    await screen.findByTestId('map-center');
    await wait(50);

    expect(screen.queryByTestId('park-here-start')).not.toBeInTheDocument();
  });

  it('shows Park Here when authenticated with no ACTIVE session', async () => {
    renderWithProviders(<MapPage />);
    expect(await screen.findByTestId('park-here-start')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start a parking session/i })).toBeInTheDocument();
  });

  it('has one locate button on a phone, on the rail, and none in the search row while a card hides the rail (LK-34)', async () => {
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])));
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    const locate = () => screen.queryAllByRole('button', { name: 'Use my location' });
    await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
    expect(locate()).toEqual([screen.getByTestId('stub-rail-locate')]);

    // A selected place's card takes the rail's room.
    await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
    expect(await screen.findByTestId('selected-spot-preview')).toBeInTheDocument();
    expect(locate()).toEqual([]);

    await user.click(screen.getByRole('button', { name: /close/i }));
    await waitFor(() => expect(locate()).toEqual([screen.getByTestId('stub-rail-locate')]));
  });

  it.each([
    ['on a desktop', true, () => new HttpResponse(null, { status: 204 })],
    // It carries the way back to the parked car.
    ['on a phone with a running record', false, () => HttpResponse.json(activeParkingSession)],
  ])('keeps the control rail beside a selected place %s (LK-34)', async (_, isDesktop, active) => {
    const desktop = stubDesktopQuery(isDesktop);
    try {
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
        http.get(`${API_BASE}/parking/sessions/active`, active),
      );
      renderWithProviders(<MapPage />);
      const user = userEvent.setup();
      await screen.findByTestId(isDesktop ? 'park-here-start' : 'active-parking-session-card');
      await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
      await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
      expect(await screen.findByTestId('selected-spot-preview')).toBeInTheDocument();

      expect(screen.getByTestId('stub-rail-locate')).toBeInTheDocument();
    } finally {
      desktop.restore();
    }
  });

  it.each([
    ['phone', false],
    ['desktop', true],
  ])('keeps "I parked" on one row only while a place is selected: %s (WEBX-07, LK-3)', async (_, isDesktop) => {
    // WMAP-27: on a phone the selected place's card and "I parked" share the room above the sheet,
    // which a toast makes smaller. On a laptop they share the room below the search panel.
    const desktop = stubDesktopQuery(isDesktop);
    try {
      server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])));
      renderWithProviders(<MapPage />);
      const user = userEvent.setup();

      expect(await screen.findByTestId('park-here-start')).not.toHaveAttribute('data-compact');
      await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
      // The desktop sidebar shows the search options without a toggle.
      if (!isDesktop) await openSearchOptions(user);
      await user.click(screen.getByRole('button', { name: 'Search nearby' }));
      await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
      expect(await screen.findByTestId('selected-spot-preview')).toBeInTheDocument();

      expect(screen.getByTestId('park-here-start')).toHaveAttribute('data-compact', 'true');

      await user.click(screen.getByRole('button', { name: /close/i }));
      await waitFor(() => expect(screen.queryByTestId('selected-spot-preview')).not.toBeInTheDocument());
      expect(screen.getByTestId('park-here-start')).not.toHaveAttribute('data-compact');
    } finally {
      desktop.restore();
    }
  });

  it('does not flash Park Here while the active query is pending', async () => {
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, async () => {
        await delay(250);
        return new HttpResponse(null, { status: 204 });
      }),
    );

    renderWithProviders(<MapPage />);
    await screen.findByTestId('map-center');

    expect(screen.queryByTestId('park-here-start')).not.toBeInTheDocument();
    expect(await screen.findByTestId('park-here-start')).toBeInTheDocument();
  });

  it('hides Park Here while ACTIVE exists and restores it after the session clears', async () => {
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => HttpResponse.json(activeParkingSession)),
    );

    const { queryClient } = renderWithProviders(<MapPage />);
    expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();
    expect(screen.queryByTestId('park-here-start')).not.toBeInTheDocument();

    act(() => {
      queryClient.setQueryData(parkingKeys.activeSession(), null);
    });

    expect(await screen.findByTestId('park-here-start')).toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-session-card')).not.toBeInTheDocument();
  });

  it('hides Park Here for COMMUNITY claim-originated ACTIVE sessions', async () => {
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () =>
        HttpResponse.json({ ...activeParkingSession, parkingSource: 'COMMUNITY' }),
      ),
    );

    renderWithProviders(<MapPage />);
    expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();
    expect(screen.queryByTestId('park-here-start')).not.toBeInTheDocument();
  });

  it('creates a session from Park Here and restores card + marker without auto-flying', async () => {
    let startCalls = 0;
    server.use(
      http.post(`${API_BASE}/parking/sessions`, async ({ request }) => {
        startCalls += 1;
        const body = (await request.json()) as { latitude: number; longitude: number };
        expect(body).toEqual({ latitude: 38.42, longitude: 27.14 });
        return HttpResponse.json(activeParkingSession, { status: 201 });
      }),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    expect(await screen.findByTestId('park-here-start')).toBeInTheDocument();

    stubParkHereLocation();
    await user.click(screen.getByTestId('park-here-cta'));

    expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();
    expect(screen.getByTestId('stub-parked-car')).toHaveAttribute('data-lat', '38.42');
    expect(screen.queryByTestId('park-here-start')).not.toBeInTheDocument();
    expect(toast.showSuccess).toHaveBeenCalledWith('Parking location saved.');
    expect(startCalls).toBe(1);
  });

  it('recovers from 409 by restoring ACTIVE UI and a friendly toast', async () => {
    let activeGets = 0;
    server.use(
      http.post(`${API_BASE}/parking/sessions`, () =>
        HttpResponse.json(
          apiErrorBody('ACTIVE_PARKING_SESSION_EXISTS', 'Active session exists'),
          { status: 409 },
        ),
      ),
      http.get(`${API_BASE}/parking/sessions/active`, () => {
        activeGets += 1;
        if (activeGets === 1) {
          return new HttpResponse(null, { status: 204 });
        }
        return HttpResponse.json(activeParkingSession);
      }),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    expect(await screen.findByTestId('park-here-start')).toBeInTheDocument();

    stubParkHereLocation();
    await user.click(screen.getByTestId('park-here-cta'));

    expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();
    expect(screen.getByTestId('stub-parked-car')).toBeInTheDocument();
    expect(screen.queryByTestId('park-here-start')).not.toBeInTheDocument();
    expect(toast.showInfo).toHaveBeenCalledWith('You already have an active parking session.');
    expect(toast.showError).not.toHaveBeenCalled();
    expect(activeGets).toBeGreaterThanOrEqual(2);
  });
});

describe('MapPage Parking Session (terminal actions)', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    server.use(http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])));
    server.use(
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json(parkingSessionLifecycleConfig),
      ),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => HttpResponse.json(activeParkingSession)),
    );
    stubGeolocation(UNANSWERED_GEOLOCATION);
    vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showInfo').mockImplementation(() => undefined);
  });

  it('completing a session clears card/marker and restores Park Here', async () => {
    server.use(
      http.post(
        `${API_BASE}/parking/sessions/${activeParkingSession.id}/complete`,
        () =>
          HttpResponse.json({
            ...activeParkingSession,
            status: 'COMPLETED',
            endedAt: '2026-07-25T11:00:00.000Z',
          }),
      ),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();
    expect(screen.getByTestId('stub-parked-car')).toBeInTheDocument();
    expect(screen.queryByTestId('park-here-start')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('active-parking-leave'));
    await user.click(screen.getByTestId('active-parking-confirm-leave'));

    expect(await screen.findByTestId('park-here-start')).toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-session-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stub-parked-car')).not.toBeInTheDocument();
    expect(toast.showSuccess).toHaveBeenCalledWith('Parking session finished.');
  });

  it('cancelling a session clears card/marker and restores Park Here', async () => {
    server.use(
      http.post(
        `${API_BASE}/parking/sessions/${activeParkingSession.id}/cancel`,
        () =>
          HttpResponse.json({
            ...activeParkingSession,
            status: 'CANCELLED',
            endedAt: '2026-07-25T11:00:00.000Z',
          }),
      ),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    expect(await screen.findByTestId('active-parking-session-card')).toBeInTheDocument();

    await user.click(screen.getByTestId('active-parking-cancel'));
    await user.click(screen.getByTestId('active-parking-confirm-cancel'));

    expect(await screen.findByTestId('park-here-start')).toBeInTheDocument();
    expect(screen.queryByTestId('active-parking-session-card')).not.toBeInTheDocument();
    expect(toast.showSuccess).toHaveBeenCalledWith('Parking session cancelled.');
  });

  it('offers to share the place just left, and hides the offer while the card of a place is open', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.post(`${API_BASE}/parking/sessions/${activeParkingSession.id}/complete`, () =>
        HttpResponse.json({ ...activeParkingSession, status: 'COMPLETED', endedAt: '2026-07-25T11:00:00.000Z' }),
      ),
    );
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('active-parking-leave'));
    await user.click(screen.getByTestId('active-parking-confirm-leave'));

    const offer = await screen.findByRole('group', { name: 'Share the spot you just left' });
    expect(offer).not.toHaveClass('hidden');
    await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));
    await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
    const card = await screen.findByTestId('selected-spot-preview');
    expect(offer).toHaveClass('hidden');

    await user.click(within(card).getByRole('button', { name: /close/i }));
    await waitFor(() => expect(offer).not.toHaveClass('hidden'));
  });

  it('shows the card that comes after a record from its head, not from where the card of the record was scrolled to', async () => {
    server.use(
      http.post(`${API_BASE}/parking/sessions/${activeParkingSession.id}/complete`, () =>
        HttpResponse.json({ ...activeParkingSession, status: 'COMPLETED', endedAt: '2026-07-25T11:00:00.000Z' }),
      ),
    );
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('active-parking-leave'));
    // With large letters the question at the foot of the card is only in view when the cards are scrolled.
    const scroller = screen.getByTestId('map-phone-card-stack').firstElementChild as HTMLElement;
    scroller.scrollTop = 300;
    await user.click(screen.getByTestId('active-parking-confirm-leave'));

    expect(scroller).toContainElement(await screen.findByRole('group', { name: 'Share the spot you just left' }));
    expect(scroller.scrollTop).toBe(0);
  });
});

describe('MapPage municipal discovery (WEB-MUNI-01)', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    server.use(http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])));
    server.use(
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json({
          confirmAfterMs: 43_200_000,
          reminderLeadMs: 3_600_000,
          autoCompleteAfterMs: 86_400_000,
        }),
      ),
    );
    stubGeolocation(UNANSWERED_GEOLOCATION);
  });

  afterEach(async () => {
    await clearUserSessionQueries(runtime.queryClient);
    resetAuth(runtime);
    restoreGeolocation();
  });

  it('does not call facilities API when the feature flag is off', async () => {
    let facilitiesHits = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => {
        facilitiesHits += 1;
        return HttpResponse.json([]);
      }),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled={false} />);
    const user = userEvent.setup();
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38.42');
    await user.type(screen.getByLabelText('Longitude'), '27.14');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    expect(await screen.findByText('Stub Address 7')).toBeInTheDocument();
    expect(facilitiesHits).toBe(0);
    expect(screen.queryByTestId('municipal-facility-results')).not.toBeInTheDocument();
    expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent('0');
  });

  it('loads municipal facilities as a separate inventory when enabled', async () => {
    const facility = makeMunicipalFacility({
      id: 'fac-map-1',
      latitude: 38.42,
      longitude: 27.14,
      displayName: 'Konak Municipal Lot',
    });

    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([facility])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38.42');
    await user.type(screen.getByLabelText('Longitude'), '27.14');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    expect(await screen.findByTestId('municipal-facility-results')).toBeInTheDocument();
    expect(screen.getByText('Municipal parking facilities')).toBeInTheDocument();
    await expectMunicipalFacilityLoaded('Konak Municipal Lot', '1');
    expect(await screen.findByText('Stub Address 7')).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'stub-select-first-facility' }));
    expect(await screen.findByTestId('selected-municipal-facility-preview')).toBeInTheDocument();
    // The fixture's only source is OpenStreetMap.
    expect(screen.getByTestId('facility-kind')).toHaveTextContent('Car park');
  });

  it('sends explicit municipal radiusMeters=5000 without changing community radius query', async () => {
    const facilityCalls: URLSearchParams[] = [];
    const spotCalls: URLSearchParams[] = [];
    const facility = makeMunicipalFacility({
      id: 'fac-radius-1',
      latitude: 38.42,
      longitude: 27.14,
      displayName: 'Radius Municipal Lot',
    });

    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        spotCalls.push(new URL(request.url).searchParams);
        return HttpResponse.json([spot]);
      }),
      http.get(`${API_BASE}/parking/facilities/nearby`, ({ request }) => {
        facilityCalls.push(new URL(request.url).searchParams);
        return HttpResponse.json([facility]);
      }),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38.42');
    await user.type(screen.getByLabelText('Longitude'), '27.14');
    // Leave community radius blank — must not omit municipal radiusMeters.
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    await expectMunicipalFacilityLoaded('Radius Municipal Lot', '1');
    expect(facilityCalls.length).toBeGreaterThan(0);
    const muni = facilityCalls[facilityCalls.length - 1];
    expect(muni.get('radiusMeters')).toBe('5000');
    expect(muni.get('radius')).toBeNull();
    expect(muni.get('lat')).toBe('38.42');
    expect(muni.get('lng')).toBe('27.14');

    expect(spotCalls.length).toBeGreaterThan(0);
    const community = spotCalls[spotCalls.length - 1];
    expect(community.get('radiusMeters')).toBeNull();
    expect(community.get('radius')).toBeNull();
    expect(screen.getByTestId('municipal-radius-active')).toHaveTextContent(/5 km/i);
  });

  it('preserves an explicitly selected municipal radius across re-search', async () => {
    const facilityCalls: string[] = [];
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, ({ request }) => {
        facilityCalls.push(new URL(request.url).searchParams.get('radiusMeters') ?? 'missing');
        return HttpResponse.json([]);
      }),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38.40');
    await user.type(screen.getByLabelText('Longitude'), '27.10');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    expect(await screen.findByTestId('municipal-facility-empty')).toBeInTheDocument();
    expect(facilityCalls.at(-1)).toBe('5000');

    await user.selectOptions(screen.getByTestId('municipal-radius-select'), '10000');
    await waitFor(() => expect(facilityCalls.at(-1)).toBe('10000'));

    // Re-run community+municipal search via map pick + Search nearby; municipal radius must stick.
    await user.click(screen.getByRole('button', { name: 'stub-pick-center' }));
    await openSearchOptions(user);
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
    await waitFor(() => {
      expect(facilityCalls.at(-1)).toBe('10000');
      expect(facilityCalls.filter((value) => value === '10000').length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('while the search after an empty one runs (WM-7)', () => {
    /** Answers the first search at once and holds the ones `held` picks until the test lets them go. */
    function serveNearby(path: string, held: (query: URLSearchParams) => boolean, rows: unknown[]) {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      server.use(
        http.get(`${API_BASE}${path}`, async ({ request }) => {
          if (!held(new URL(request.url).searchParams)) return HttpResponse.json([]);
          await gate;
          return HttpResponse.json(rows);
        }),
      );
      return () => release();
    }

    it('shows the car parks of a wider radius as loading, not as missing, and keeps the keyboard', async () => {
      server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
      const answer = serveNearby('/parking/facilities/nearby', (query) => query.get('radiusMeters') === '10000', [
        makeMunicipalFacility({ id: 'wide', displayName: 'Uzak Otopark' }),
      ]);
      renderWithProviders(<MapPage municipalDiscoveryEnabled />, { initialEntries: ['/map?lat=38.42&lng=27.14'] });
      const user = userEvent.setup();
      expect(await screen.findByTestId('municipal-facility-empty')).toHaveTextContent(/within 5 km/i);
      await expectSettledMapSheetSummary(/No visible results/);

      await user.click(screen.getByTestId('municipal-radius-expand'));

      expect(await screen.findByTestId('municipal-facility-loading')).toBeInTheDocument();
      expect(screen.queryByTestId('municipal-facility-empty')).not.toBeInTheDocument();
      expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent('Searching nearby…');
      expect(screen.getByTestId('municipal-radius-select')).toBeEnabled();
      // The pressed button is gone: the focus stays in its list, at the top.
      expect(screen.getByTestId('municipal-facility-results')).toHaveFocus();

      answer();
      expect(await screen.findByText('Uzak Otopark')).toBeInTheDocument();
      expect(screen.queryByTestId('municipal-facility-loading')).not.toBeInTheDocument();
    });

    it('keeps the spots of the search before on screen until the next answer', async () => {
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, async ({ request }) => {
          if (new URL(request.url).searchParams.get('lat') === '41.5') await new Promise(() => undefined);
          return HttpResponse.json([spot]);
        }),
      );
      renderWithProviders(<MapPage />, { initialEntries: ['/map?lat=38.42&lng=27.14'] });
      expect(await screen.findByRole('link', { name: 'Stub Address 7' })).toBeInTheDocument();

      await userEvent.setup().click(screen.getByRole('button', { name: 'stub-pick-center' }));
      await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5'));

      expect(screen.getByRole('link', { name: 'Stub Address 7' })).toBeInTheDocument();
      expect(screen.queryByRole('status', { name: 'Searching nearby spots' })).not.toBeInTheDocument();
    });

    it('shows the spots of the next place as loading, not as missing', async () => {
      const answer = serveNearby('/parking/spots/nearby', (query) => query.get('lat') === '41.5', [spot]);
      renderWithProviders(<MapPage />, { initialEntries: ['/map?lat=38.42&lng=27.14'] });
      expect(await screen.findByText('No spots nearby', { selector: 'h1,h2,h3,p' })).toBeInTheDocument();

      await userEvent.setup().click(screen.getByRole('button', { name: 'stub-pick-center' }));

      expect(await screen.findByRole('status', { name: 'Searching nearby spots' })).toBeInTheDocument();
      expect(screen.queryByText('No spots nearby')).not.toBeInTheDocument();
      expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent('Searching nearby…');

      answer();
      expect(await screen.findByRole('link', { name: 'Stub Address 7' })).toBeInTheDocument();
    });
  });

  it('shows municipal empty state without hiding community spots', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38.42');
    await user.type(screen.getByLabelText('Longitude'), '27.14');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    expect(await screen.findByTestId('municipal-facility-empty')).toBeInTheDocument();
    expect(screen.getByTestId('municipal-facility-empty')).toHaveTextContent(/within 5 km/i);
    expect(screen.getByTestId('municipal-radius-expand')).toBeInTheDocument();
    expect(screen.getByText('Stub Address 7')).toBeInTheDocument();
  });

  it('keeps community parking, session actions, attribution and freshness when municipal is on', async () => {
    const facility = makeMunicipalFacility({
      id: 'fac-coexist',
      displayName: 'Coexist Municipal Lot',
      latitude: 38.42,
      longitude: 27.14,
      availableSpaces: 12,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      availabilitySource: 'izmir-izum-otoparklar',
      contributingSourceKeys: ['izmir-izum-otoparklar'],
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
      attribution: 'Izmir Buyuksehir Belediyesi / IZUM',
    });

    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([facility])),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38.42');
    await user.type(screen.getByLabelText('Longitude'), '27.14');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    expect(await screen.findByText('Stub Address 7')).toBeInTheDocument();
    expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1');
    await expectMunicipalFacilityLoaded('Coexist Municipal Lot', '1');
    expect(screen.getByTestId('map-layer-community')).toBeInTheDocument();
    expect(screen.getByTestId('map-layer-municipal')).toBeInTheDocument();
    expect(screen.getByTestId('municipal-filter-availability-available')).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'stub-select-first-facility' }));
    const preview = await screen.findByTestId('selected-municipal-facility-preview');
    expect(preview).toHaveTextContent('Coexist Municipal Lot');
    expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent(/Live occupancy/i);
    expect(preview).toHaveTextContent(/İZUM|IZUM|Büyükşehir|Buyuksehir/i);
    expect(screen.getByTestId('park-here-at-facility')).toBeInTheDocument();
    expect(screen.getByText('Stub Address 7')).toBeInTheDocument();
  });

  it('shows municipal error state while community spots still render', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL', 'fail'), { status: 500 }),
      ),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38.42');
    await user.type(screen.getByLabelText('Longitude'), '27.14');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    expect(await screen.findByTestId('municipal-facility-error')).toBeInTheDocument();
    expect(screen.getByText('Stub Address 7')).toBeInTheDocument();
  });

  it('filters municipal markers and sidebar client-side without extra facilities requests', async () => {
    let facilitiesHits = 0;
    const izum = makeMunicipalFacility({
      id: 'fac-izum',
      displayName: 'IZUM Lot',
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
      availableSpaces: 5,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      facilityType: 'OFF_STREET',
      latitude: 38.42,
      longitude: 27.14,
    });
    const osm = makeMunicipalFacility({
      id: 'fac-osm',
      displayName: 'OSM Lot',
      sourceLabel: 'OpenStreetMap contributors / Geofabrik GmbH',
      availableSpaces: null,
      facilityType: 'UNKNOWN',
      latitude: 38.421,
      longitude: 27.141,
    });

    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => {
        facilitiesHits += 1;
        return HttpResponse.json([izum, osm]);
      }),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38.42');
    await user.type(screen.getByLabelText('Longitude'), '27.14');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    expect(await screen.findByText('IZUM Lot')).toBeInTheDocument();
    expect(screen.getByText('OSM Lot')).toBeInTheDocument();
    expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent('2');
    expect(facilitiesHits).toBe(1);

    await user.click(screen.getByTestId('municipal-filter-availability-available'));
    expect(screen.getByText('IZUM Lot')).toBeInTheDocument();
    expect(screen.queryByText('OSM Lot')).not.toBeInTheDocument();
    expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent('1');
    expect(screen.getByText('Facilities: 1 of 2')).toBeInTheDocument();
    expect(facilitiesHits).toBe(1);

    await user.click(screen.getByTestId('municipal-filter-clear'));
    expect(screen.getByText('OSM Lot')).toBeInTheDocument();
    expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent('2');
    expect(facilitiesHits).toBe(1);
  });

  it('clears the selected municipal preview when filters hide that facility', async () => {
    const available = makeMunicipalFacility({
      id: 'fac-available',
      displayName: 'Available Lot',
      availableSpaces: 4,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      latitude: 38.42,
      longitude: 27.14,
    });
    const unavailable = makeMunicipalFacility({
      id: 'fac-hidden',
      displayName: 'Unavailable Lot',
      availableSpaces: 0,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      latitude: 38.421,
      longitude: 27.141,
    });

    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () =>
        HttpResponse.json([available, unavailable]),
      ),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38.42');
    await user.type(screen.getByLabelText('Longitude'), '27.14');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    await user.click(await screen.findByRole('button', { name: 'stub-select-first-facility' }));
    expect(await screen.findByTestId('selected-municipal-facility-preview')).toBeInTheDocument();

    await user.click(screen.getByTestId('municipal-filter-availability-unavailable'));
    expect(screen.queryByTestId('selected-municipal-facility-preview')).not.toBeInTheDocument();
  });
});

describe('MapPage dual-inventory layer visibility (WEB-MUNI-05)', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    window.history.replaceState(null, '', '/');
    server.use(http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])));
    server.use(
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json({
          confirmAfterMs: 43_200_000,
          reminderLeadMs: 3_600_000,
          autoCompleteAfterMs: 86_400_000,
        }),
      ),
    );
    stubGeolocation(UNANSWERED_GEOLOCATION);
  });

  afterEach(async () => {
    await clearUserSessionQueries(runtime.queryClient);
    resetAuth(runtime);
    restoreGeolocation();
    window.history.replaceState(null, '', '/');
  });

  async function searchNear(user: ReturnType<typeof userEvent.setup>) {
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38.42');
    await user.type(screen.getByLabelText('Longitude'), '27.14');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
  }

  it('defaults both layers visible and omits controls when discovery flag is off', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled={false} />);
    const user = userEvent.setup();
    await searchNear(user);

    expect(await screen.findByText('Stub Address 7')).toBeInTheDocument();
    expect(screen.queryByTestId('map-layer-visibility-controls')).not.toBeInTheDocument();
    expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1');
  });

  it('toggles community and municipal layers independently without refetch', async () => {
    let spotsHits = 0;
    let facilitiesHits = 0;
    const facility = makeMunicipalFacility({
      id: 'fac-layer-1',
      displayName: 'Layer Lot',
      latitude: 38.42,
      longitude: 27.14,
      availableSpaces: 3,
    });

    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => {
        spotsHits += 1;
        return HttpResponse.json([spot]);
      }),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => {
        facilitiesHits += 1;
        return HttpResponse.json([facility]);
      }),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    expect(await screen.findByTestId('map-layer-visibility-controls')).toBeInTheDocument();
    expect(screen.getByTestId('map-layer-community')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('map-layer-municipal')).toHaveAttribute('aria-pressed', 'true');
    // Wait for inventory settlement; layer chrome can mount before MSW responses resolve.
    await expectMunicipalFacilityLoaded('Layer Lot', '1');
    expect(await screen.findByText('Stub Address 7')).toBeInTheDocument();
    expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1');
    expect(spotsHits).toBe(1);
    expect(facilitiesHits).toBe(1);

    await user.click(screen.getByTestId('map-layer-municipal'));
    expect(screen.getByTestId('map-layer-municipal')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('municipal-facility-results')).not.toBeInTheDocument();
    expect(screen.queryByText('Layer Lot')).not.toBeInTheDocument();
    expect(screen.getByText('Stub Address 7')).toBeInTheDocument();
    expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent('0');
    expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1');
    expect(spotsHits).toBe(1);
    expect(facilitiesHits).toBe(1);

    await user.click(screen.getByTestId('map-layer-community'));
    expect(screen.getByTestId('map-layer-community')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText('Stub Address 7')).not.toBeInTheDocument();
    expect(await screen.findByTestId('map-layers-both-hidden')).toBeInTheDocument();
    expect(screen.getByTestId('map-layers-both-hidden')).toHaveTextContent(
      /No map layers are currently visible/i,
    );
    expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('0');
    expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent('0');
    expect(spotsHits).toBe(1);
    expect(facilitiesHits).toBe(1);

    await user.click(screen.getByTestId('map-layer-municipal'));
    expect(screen.queryByTestId('map-layers-both-hidden')).not.toBeInTheDocument();
    await expectMunicipalFacilityLoaded('Layer Lot', '1');
    expect(spotsHits).toBe(1);
    expect(facilitiesHits).toBe(1);
  });

  it('preserves municipal filters while the municipal layer is hidden', async () => {
    const izum = makeMunicipalFacility({
      id: 'fac-izum-layer',
      displayName: 'IZUM Visible',
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
      availableSpaces: 5,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      facilityType: 'OFF_STREET',
      latitude: 38.42,
      longitude: 27.14,
    });
    const osm = makeMunicipalFacility({
      id: 'fac-osm-layer',
      displayName: 'OSM Hidden By Filter',
      sourceLabel: 'OpenStreetMap contributors / Geofabrik GmbH',
      availableSpaces: null,
      facilityType: 'UNKNOWN',
      latitude: 38.421,
      longitude: 27.141,
    });

    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([izum, osm])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    expect(await screen.findByText('IZUM Visible')).toBeInTheDocument();
    await user.click(screen.getByTestId('municipal-filter-availability-available'));
    expect(screen.queryByText('OSM Hidden By Filter')).not.toBeInTheDocument();
    expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent('1');

    await user.click(screen.getByTestId('map-layer-municipal'));
    expect(screen.queryByTestId('municipal-facility-results')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('map-layer-municipal'));
    expect(await screen.findByText('IZUM Visible')).toBeInTheDocument();
    expect(screen.queryByText('OSM Hidden By Filter')).not.toBeInTheDocument();
    expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent('1');
  });

  it('clears only the selected inventory when its layer is hidden', async () => {
    const facility = makeMunicipalFacility({
      id: 'fac-sel',
      displayName: 'Select Lot',
      latitude: 38.42,
      longitude: 27.14,
    });
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([facility])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    expect(await screen.findByText('Select Lot')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'stub-select-first-facility' }));
    expect(await screen.findByTestId('selected-municipal-facility-preview')).toBeInTheDocument();

    await user.click(screen.getByTestId('map-layer-community'));
    expect(screen.getByTestId('selected-municipal-facility-preview')).toBeInTheDocument();

    await user.click(screen.getByTestId('map-layer-municipal'));
    expect(screen.queryByTestId('selected-municipal-facility-preview')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('map-layer-community'));
    await user.click(screen.getByTestId('map-layer-municipal'));
    expect(screen.queryByTestId('selected-municipal-facility-preview')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'stub-select-first-spot' }));
    expect(await screen.findByTestId('selected-spot-preview')).toBeInTheDocument();
    await user.click(screen.getByTestId('map-layer-community'));
    expect(screen.queryByTestId('selected-spot-preview')).not.toBeInTheDocument();
  });

  it('supports keyboard activation of layer toggles', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () =>
        HttpResponse.json([makeMunicipalFacility({ latitude: 38.42, longitude: 27.14 })]),
      ),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    const municipalToggle = await screen.findByTestId('map-layer-municipal');
    municipalToggle.focus();
    expect(municipalToggle).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(municipalToggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('municipal-facility-results')).not.toBeInTheDocument();
  });

  it('keeps focus on the activated layer toggle when hiding a selected municipal result', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () =>
        HttpResponse.json([
          makeMunicipalFacility({
            id: 'fac-focus',
            displayName: 'Focus Lot',
            latitude: 38.42,
            longitude: 27.14,
          }),
        ]),
      ),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    await user.click(await screen.findByRole('button', { name: 'stub-select-first-facility' }));
    expect(await screen.findByTestId('selected-municipal-facility-preview')).toBeInTheDocument();

    const municipalToggle = screen.getByTestId('map-layer-municipal');
    municipalToggle.focus();
    await user.keyboard('{Enter}');

    expect(municipalToggle).toHaveFocus();
    expect(screen.queryByTestId('selected-municipal-facility-preview')).not.toBeInTheDocument();
  });

  it.each([
    ['municipal facility: Announce Lot', { contributingSourceKeys: ['izmir-izum-otoparklar'] }],
    // OpenStreetMap lists every kind of car park: the card does not call these municipal either.
    ['car park: Announce Lot', { contributingSourceKeys: ['osm-geofabrik-turkey'] }],
    ['car park: Car park', { contributingSourceKeys: ['osm-geofabrik-turkey'], displayName: null, addressText: null }],
  ])('announces marker-driven selection without repeating the same message for list selection: %s', async (selected, facility) => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () =>
        HttpResponse.json([
          makeMunicipalFacility({
            id: 'fac-announce',
            displayName: 'Announce Lot',
            latitude: 38.42,
            longitude: 27.14,
            ...facility,
          }),
        ]),
      ),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    expect(screen.getByRole('region', { name: 'Interactive parking discovery map' })).toBeInTheDocument();
    expect(screen.getByTestId('stub-map-selection')).toHaveTextContent('');

    await user.click(await screen.findByRole('button', { name: 'stub-select-first-facility' }));
    expect(screen.getByTestId('stub-map-selection')).toHaveTextContent(
      `Selected ${selected}`,
    );

    await user.click(screen.getByTestId('municipal-facility-result'));
    expect(screen.getByTestId('stub-map-selection')).toHaveTextContent('');
  });

  it('announces a spot without an address by its coordinates, as its card does (WM-13)', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([{ ...spot, addressText: null }])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
    );
    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));

    expect(screen.getByTestId('stub-map-selection')).toHaveTextContent(
      'Selected community spot: 41.51000, 29.51000',
    );
    expect(screen.getByTestId('selected-spot-preview')).toHaveTextContent('41.51000, 29.51000');
  });

  it('hydrates municipal filters and layer visibility from URL params', async () => {
    let spotsHits = 0;
    let facilitiesHits = 0;
    const izum = makeMunicipalFacility({
      id: 'fac-url-izum',
      displayName: 'URL Visible',
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
      availableSpaces: 5,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      facilityType: 'OFF_STREET',
      latitude: 38.42,
      longitude: 27.14,
    });
    const osm = makeMunicipalFacility({
      id: 'fac-url-osm',
      displayName: 'URL Hidden',
      sourceLabel: 'OpenStreetMap contributors / Geofabrik GmbH',
      availableSpaces: null,
      facilityType: 'UNKNOWN',
      latitude: 38.421,
      longitude: 27.141,
    });

    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => {
        spotsHits += 1;
        return HttpResponse.json([spot]);
      }),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => {
        facilitiesHits += 1;
        return HttpResponse.json([izum, osm]);
      }),
    );

    const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: [
        '/map?communityLayer=0&municipalAvailability=available&municipalSources=Izmir%20Buyuksehir%20Belediyesi%20%2F%20IZUM',
      ],
    });
    const user = userEvent.setup();
    await searchNear(user);

    expect(await screen.findByTestId('map-layer-visibility-controls')).toBeInTheDocument();
    expect(screen.getByTestId('map-layer-community')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('map-layer-municipal')).toHaveAttribute('aria-pressed', 'true');
    // Await filtered municipal settlement; URL-derived filters apply before results arrive.
    await expectMunicipalFacilityLoaded('URL Visible', '1');
    expect(screen.queryByText('Stub Address 7')).not.toBeInTheDocument();
    expect(screen.queryByText('URL Hidden')).not.toBeInTheDocument();
    expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('0');
    expect(router.state.location.search).toContain('communityLayer=0');
    expect(router.state.location.search).toContain('municipalAvailability=available');
    expect(router.state.location.search).toContain('municipalSources=');
    expect(spotsHits).toBe(1);
    expect(facilitiesHits).toBe(1);
  });

  it('restores filter and layer state from browser history without refetch', async () => {
    let spotsHits = 0;
    let facilitiesHits = 0;
    const availableStreet = makeMunicipalFacility({
      id: 'fac-history-1',
      displayName: 'History Match',
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
      availableSpaces: 2,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      facilityType: 'ON_STREET',
      latitude: 38.42,
      longitude: 27.14,
    });
    const unavailableLot = makeMunicipalFacility({
      id: 'fac-history-2',
      displayName: 'History Hidden',
      sourceLabel: 'OpenStreetMap contributors / Geofabrik GmbH',
      availableSpaces: 0,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      facilityType: 'OFF_STREET',
      latitude: 38.421,
      longitude: 27.141,
    });

    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => {
        spotsHits += 1;
        return HttpResponse.json([spot]);
      }),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => {
        facilitiesHits += 1;
        return HttpResponse.json([availableStreet, unavailableLot]);
      }),
    );

    const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    expect(await screen.findByText('History Match')).toBeInTheDocument();
    await user.click(screen.getByTestId('municipal-filter-availability-available'));
    await user.click(screen.getByTestId('map-layer-community'));

    await waitFor(() => {
      expect(router.state.location.search).toContain('communityLayer=0');
      expect(router.state.location.search).toContain('municipalAvailability=available');
    });
    expect(screen.queryByText('Stub Address 7')).not.toBeInTheDocument();
    expect(screen.getByText('History Match')).toBeInTheDocument();
    expect(screen.queryByText('History Hidden')).not.toBeInTheDocument();
    expect(spotsHits).toBe(1);
    expect(facilitiesHits).toBe(1);

    await act(async () => {
      await router.navigate(-1);
    });
    await waitFor(() => {
      expect(screen.getByTestId('map-layer-community')).toHaveAttribute('aria-pressed', 'true');
    });
    expect(screen.getByText('Stub Address 7')).toBeInTheDocument();
    expect(screen.getByText('History Match')).toBeInTheDocument();
    expect(screen.queryByText('History Hidden')).not.toBeInTheDocument();

    await act(async () => {
      await router.navigate(-1);
    });
    await waitFor(() => {
      expect(screen.getByTestId('map-layer-community')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('municipal-filter-availability-available')).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    });
    expect(screen.getByText('Stub Address 7')).toBeInTheDocument();
    expect(screen.getByText('History Match')).toBeInTheDocument();
    expect(screen.getByText('History Hidden')).toBeInTheDocument();
    expect(spotsHits).toBe(1);
    expect(facilitiesHits).toBe(1);
  });

  it('renders Turkish layer labels', async () => {
    const { withLocale } = await import('@/test/utils');
    await withLocale('tr');
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Arama seçenekleri' }));
    await user.type(screen.getByLabelText('Enlem'), '38.42');
    await user.type(screen.getByLabelText('Boylam'), '27.14');
    await user.click(screen.getByRole('button', { name: 'Yakında ara' }));

    expect(await screen.findByText('Harita katmanları')).toBeInTheDocument();
    expect(screen.getByTestId('map-layer-community')).toHaveTextContent('Topluluk park yerleri');
    expect(screen.getByTestId('map-layer-municipal')).toHaveTextContent('Belediye tesisleri');
  });
});

describe('MapPage dual-inventory empty chrome (WEB-MUNI-06)', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    server.use(http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])));
    server.use(
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
    );
    server.use(
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json({
          confirmAfterMs: 43_200_000,
          reminderLeadMs: 3_600_000,
          autoCompleteAfterMs: 86_400_000,
        }),
      ),
    );
    stubGeolocation(UNANSWERED_GEOLOCATION);
  });

  afterEach(async () => {
    await clearUserSessionQueries(runtime.queryClient);
    resetAuth(runtime);
    restoreGeolocation();
  });

  async function searchNear(user: ReturnType<typeof userEvent.setup>) {
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '38.42');
    await user.type(screen.getByLabelText('Longitude'), '27.14');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
  }

  it('municipal-only results do not show community-only nothing-nearby chrome', async () => {
    let spotsHits = 0;
    let facilitiesHits = 0;
    const facility = makeMunicipalFacility({
      id: 'fac-empty-1',
      displayName: 'Chrome Lot',
      latitude: 38.42,
      longitude: 27.14,
    });
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => {
        spotsHits += 1;
        return HttpResponse.json([]);
      }),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => {
        facilitiesHits += 1;
        return HttpResponse.json([facility]);
      }),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    expect(await screen.findByText('Chrome Lot')).toBeInTheDocument();
    expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent(/municipal facility/i);
    expect(screen.getByTestId('map-sheet-summary')).not.toHaveTextContent('No spots nearby');
    expect(screen.getByText('No community spots nearby')).toBeInTheDocument();
    expect(screen.queryByText('No spots nearby')).not.toBeInTheDocument();

    await openSearchOptions(user);
    expect(screen.getByTestId('map-sheet-show-results')).toHaveTextContent(/municipal facility/i);
    await user.click(screen.getByTestId('map-sheet-show-results'));
    expect(screen.getByTestId('municipal-facility-results')).toBeInTheDocument();
    expect(spotsHits).toBe(1);
    expect(facilitiesHits).toBe(1);
  });

  it('community-only results keep legacy community summary', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    expect(await screen.findByText('Stub Address 7')).toBeInTheDocument();
    expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent(/spot nearby/i);
    await openSearchOptions(user);
    expect(screen.getByTestId('map-sheet-show-results')).toHaveTextContent(/result/i);
  });

  it('dual results summarize both inventories separately', async () => {
    const facility = makeMunicipalFacility({
      id: 'fac-dual-1',
      displayName: 'Dual Lot',
      latitude: 38.42,
      longitude: 27.14,
    });
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([facility])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    expect(await screen.findByText('Stub Address 7')).toBeInTheDocument();
    expect(await screen.findByText('Dual Lot')).toBeInTheDocument();
    expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent(/community spots/i);
    expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent(/municipal facilities/i);
    await openSearchOptions(user);
    expect(screen.getByTestId('map-sheet-show-results')).toHaveTextContent('Show results: 1 community, 1 municipal');
  });

  it('true empty differs from both-hidden', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    await expectSettledMapSheetSummary('No visible results nearby');
    expect(screen.queryByTestId('map-layers-both-hidden')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('map-layer-community'));
    await user.click(screen.getByTestId('map-layer-municipal'));
    expect(screen.getByTestId('map-layers-both-hidden')).toBeInTheDocument();
    expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent(
      'No map layers are currently visible',
    );
    await openSearchOptions(user);
    expect(screen.getByTestId('map-sheet-results-hint')).toHaveTextContent(/Turn on Community/i);
  });

  it('municipal filtered-empty summary differs from true empty', async () => {
    let facilitiesHits = 0;
    const facility = makeMunicipalFacility({
      id: 'fac-filter-empty',
      displayName: 'Filter Lot',
      latitude: 38.42,
      longitude: 27.14,
      availableSpaces: 2,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
    });
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => {
        facilitiesHits += 1;
        return HttpResponse.json([facility]);
      }),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);
    expect(await screen.findByText('Filter Lot')).toBeInTheDocument();

    await user.click(screen.getByTestId('municipal-filter-availability-unavailable'));
    expect(screen.getByText('No facilities match these filters')).toBeInTheDocument();
    expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent(
      'No municipal facilities match filters',
    );
    await openSearchOptions(user);
    expect(screen.getByTestId('map-sheet-show-results')).toBeInTheDocument();
    expect(facilitiesHits).toBe(1);
  });

  it('partial community failure preserves municipal results chrome', async () => {
    const facility = makeMunicipalFacility({
      id: 'fac-partial',
      displayName: 'Healthy Lot',
      latitude: 38.42,
      longitude: 27.14,
    });
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () =>
        HttpResponse.json({ message: 'boom' }, { status: 500 }),
      ),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([facility])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);

    expect(await screen.findByText('Healthy Lot')).toBeInTheDocument();
    expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent(/municipal facility/i);
    expect(screen.getByTestId('map-sheet-summary')).not.toHaveTextContent("Couldn't load results");
  });

  it('layer toggle recomputes summary without refetch', async () => {
    let spotsHits = 0;
    let facilitiesHits = 0;
    const facility = makeMunicipalFacility({
      id: 'fac-toggle-chrome',
      displayName: 'Toggle Lot',
      latitude: 38.42,
      longitude: 27.14,
    });
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => {
        spotsHits += 1;
        return HttpResponse.json([]);
      }),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => {
        facilitiesHits += 1;
        return HttpResponse.json([facility]);
      }),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await searchNear(user);
    expect(await screen.findByText('Toggle Lot')).toBeInTheDocument();
    expect(spotsHits).toBe(1);
    expect(facilitiesHits).toBe(1);

    await user.click(screen.getByTestId('map-layer-municipal'));
    expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent('No visible results nearby');
    await user.click(screen.getByTestId('map-layer-municipal'));
    expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent(/municipal facility/i);
    expect(spotsHits).toBe(1);
    expect(facilitiesHits).toBe(1);
  });

  it('flag-off UI keeps community-only empty copy', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled={false} />);
    const user = userEvent.setup();
    await searchNear(user);

    await expectSettledMapSheetSummary('No spots nearby');
    expect(screen.getByRole('heading', { name: 'No spots nearby' })).toBeInTheDocument();
    expect(screen.queryByText('No community spots nearby')).not.toBeInTheDocument();
    expect(screen.queryByText(/municipal facility/i)).not.toBeInTheDocument();
  });

  it('renders Turkish municipal-only summary', async () => {
    const { withLocale } = await import('@/test/utils');
    await withLocale('tr');
    const facility = makeMunicipalFacility({
      id: 'fac-tr-chrome',
      displayName: 'TR Lot',
      latitude: 38.42,
      longitude: 27.14,
    });
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([facility])),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Arama seçenekleri' }));
    await user.type(screen.getByLabelText('Enlem'), '38.42');
    await user.type(screen.getByLabelText('Boylam'), '27.14');
    await user.click(screen.getByRole('button', { name: 'Yakında ara' }));

    expect(await screen.findByText('TR Lot')).toBeInTheDocument();
    expect(screen.getByTestId('map-sheet-summary')).toHaveTextContent(/belediye tesisi/i);
    expect(screen.getByTestId('map-sheet-summary')).not.toHaveTextContent('Yakında park yeri yok');
  });

  it('preserves smartReturn=1 while syncing municipal URL state', async () => {
    const facility = makeMunicipalFacility({
      id: 'fac-smart-return-url',
      displayName: 'Smart Return Lot',
      latitude: 38.4237,
      longitude: 27.1428,
      availableSpaces: 4,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
    });
    server.use(
      http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturnSettings)),
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([facility])),
    );

    const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?smartReturn=1&communityLayer=0&municipalAvailability=available'],
    });

    expect(await screen.findByText('Showing parking near your saved home.')).toBeInTheDocument();
    expect(await screen.findByText('Smart Return Lot')).toBeInTheDocument();
    expect(screen.getByTestId('map-layer-community')).toHaveAttribute('aria-pressed', 'false');
    expect(router.state.location.search).toContain('smartReturn=1');
    expect(router.state.location.search).toContain('communityLayer=0');
    expect(router.state.location.search).toContain('municipalAvailability=available');
  });

  it('drops invalid stale municipal URL params safely after data loads', async () => {
    const facility = makeMunicipalFacility({
      id: 'fac-stale-url',
      displayName: 'Stale Safe Lot',
      latitude: 38.42,
      longitude: 27.14,
      availableSpaces: 3,
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
      facilityType: 'OFF_STREET',
    });
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([facility])),
    );

    const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: [
        '/map?municipalAvailability=nope&municipalSources=Missing%20Source&municipalTypes=NOT_REAL&municipalProvenance=2',
      ],
    });
    const user = userEvent.setup();
    await searchNear(user);

    expect(await screen.findByText('Stale Safe Lot')).toBeInTheDocument();
    expect(screen.queryByText('No facilities match these filters')).not.toBeInTheDocument();
    // Only the point that was searched is left.
    await waitFor(() => {
      expect(router.state.location.search).toBe('?lat=38.42&lng=27.14');
    });
  });

  it('keeps a facility selected from the URL while its results load, and drops one that is not there', async () => {
    const facility = makeMunicipalFacility({
      id: 'fac-url',
      displayName: 'Linked Lot',
      latitude: 38.42,
      longitude: 27.14,
    });
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([facility])),
      http.get(`${API_BASE}/parking/facilities/fac-gone`, () =>
        HttpResponse.json(apiErrorBody('FACILITY_NOT_FOUND', 'Facility not found'), { status: 404 }),
      ),
    );

    const linked = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14&facility=fac-url'],
    });

    expect(await screen.findByTestId('municipal-facility-view-details')).toBeInTheDocument();
    expect(linked.router.state.location.search).toBe('?lat=38.42&lng=27.14&facility=fac-url');
    // On a phone the sheet stays down under the preview.
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();
    linked.unmount();

    const stale = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14&facility=fac-gone'],
    });

    expect(await screen.findByText('Linked Lot')).toBeInTheDocument();
    await waitFor(() => expect(stale.router.state.location.search).toBe('?lat=38.42&lng=27.14'));
    expect(screen.queryByTestId('municipal-facility-view-details')).not.toBeInTheDocument();
    // No preview is coming, so the results open as they do after any search.
    expect(screen.getByRole('button', { name: /Search results, half/ })).toBeInTheDocument();
  });

  it('opens a phone card stack that is taller than its room at the selected place, with its actions', async () => {
    // WMAP-27: the selected place's card is the last of the stack. The stack scrolls when it is
    // taller than the room above the sheet; opened at its top, the card's last button lay out of view.
    const scrollHeight = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    try {
      const first = makeMunicipalFacility({
        id: 'fac-first',
        displayName: 'First Lot',
        latitude: 38.421,
        longitude: 27.141,
      });
      const facility = makeMunicipalFacility({
        id: 'fac-url',
        displayName: 'Linked Lot',
        latitude: 38.42,
        longitude: 27.14,
      });
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
        http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([first, facility])),
      );
      const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
        initialEntries: ['/map?lat=38.42&lng=27.14&facility=fac-url'],
      });
      const user = userEvent.setup();

      expect(await screen.findByTestId('municipal-facility-view-details')).toBeInTheDocument();
      const scroller = () => screen.getByTestId('map-phone-card-stack').firstElementChild as HTMLElement;
      expect(scroller().scrollTop).toBe(900);

      // The user scrolls the cards up, then picks another place on the map: its card opens at the end
      // of the stack again.
      scroller().scrollTop = 0;
      await user.click(screen.getByRole('button', { name: 'stub-select-first-facility' }));
      await waitFor(() => expect(router.state.location.search).toContain('facility=fac-first'));
      expect(scroller().scrollTop).toBe(900);
    } finally {
      scrollHeight.mockRestore();
    }
  });

  it('adds no history entry when the same layers stand in another order in the URL', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/roadside/nearby`, () => HttpResponse.json([])),
    );
    const actions: string[] = [];
    runtime.router.subscribe((state) => actions.push(state.historyAction));

    // A hand-written URL: the layer key stands before the search.
    const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?communityLayer=0&lat=38.42&lng=27.14'],
    });
    await waitFor(() =>
      expect(router.state.location.search).toBe('?lat=38.42&lng=27.14&communityLayer=0'),
    );
    expect(actions).not.toContain('PUSH');

    // Another owner of the URL adds its entry behind the layer key, as the assistant does.
    await act(async () => {
      await router.navigate('/map?lat=38.42&lng=27.14&communityLayer=0&foo=bar');
    });
    await waitFor(() =>
      expect(router.state.location.search).toBe('?foo=bar&lat=38.42&lng=27.14&communityLayer=0'),
    );

    // One step back leaves that entry: putting its keys in order added none.
    await act(async () => {
      await router.navigate(-1);
    });
    await waitFor(() =>
      expect(router.state.location.search).toBe('?lat=38.42&lng=27.14&communityLayer=0'),
    );
  });

  it('keeps a roadside selection from the URL until the roadside answer is there', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
      // Slower than the facility answer, which does not hold a roadside segment.
      http.get(`${API_BASE}/parking/roadside/nearby`, async () => {
        await delay(150);
        return HttpResponse.json([
          {
            id: 'seg-url',
            displayName: 'Linked Kerb',
            district: null,
            neighborhood: null,
            address: null,
            latitude: 38.42,
            longitude: 27.14,
            capacityTotal: 12,
            availableSpaces: null,
            sourceAgeClassification: null,
            attribution: null,
            legalStatusUnknown: true,
            updatedAt: null,
          },
        ]);
      }),
    );

    const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14&facility=seg-url'],
    });

    expect(await screen.findByTestId('selected-municipal-facility-preview')).toHaveTextContent(
      'Linked Kerb',
    );
    expect(router.state.location.search).toBe('?lat=38.42&lng=27.14&facility=seg-url');
  });

  it('preserves unrelated params while syncing municipal URL state', async () => {
    const facility = makeMunicipalFacility({
      id: 'fac-unrelated-url',
      displayName: 'Related Lot',
      latitude: 38.4237,
      longitude: 27.1428,
      availableSpaces: 4,
    });
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([facility])),
    );

    const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?foo=bar&smartReturn=1'],
    });
    const user = userEvent.setup();
    await searchNear(user);

    await user.click(screen.getByTestId('map-layer-community'));

    await waitFor(() => {
      expect(router.state.location.search).toContain('foo=bar');
      expect(router.state.location.search).toContain('smartReturn=1');
      expect(router.state.location.search).toContain('communityLayer=0');
    });
  });

  it('flag-off canonicalization strips municipal URL state but preserves smartReturn', async () => {
    server.use(
      http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturnSettings)),
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
    );

    const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled={false} />, {
      initialEntries: [
        '/map?smartReturn=1&communityLayer=0&municipalLayer=0&municipalAvailability=available&municipalSources=IZUM',
      ],
    });

    expect(await screen.findByText('Showing parking near your saved home.')).toBeInTheDocument();
    // The distance of the search around the saved home is the account's and stays out of the URL.
    await waitFor(() => {
      expect(router.state.location.search).toBe('?smartReturn=1');
    });
    expect(screen.queryByTestId('map-layer-visibility-controls')).not.toBeInTheDocument();
    expect(screen.queryByTestId('municipal-facility-filters')).not.toBeInTheDocument();
  });
});

describe('MapPage keeps discovery results current (#669)', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${API_BASE}/parking/roadside/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json(parkingSessionLifecycleConfig),
      ),
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
    );
    // No position yet: the page searches only where the test does.
    stubGeolocation(UNANSWERED_GEOLOCATION);
    // Frozen clock that the test advances; real time still flows so msw and user-event settle.
    // The file-level beforeEach mocked Date only, so reset it before installing fake timers.
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(TEST_NOW);
  });

  afterEach(() => {
    restoreGeolocation();
  });

  async function searchAt(user: ReturnType<typeof userEvent.setup>) {
    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Latitude'), '41.5');
    await user.type(screen.getByLabelText('Longitude'), '29.5');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it('refetches nearby spots on an interval, ticks the countdown and drops an expired spot', async () => {
    // The server never returns an expired spot, so the client drops one only while refreshes fail.
    const expiring: PublicSpot = {
      ...spot,
      addressText: 'Expiring Lane',
      createdAt: new Date(TEST_NOW.getTime() - 60_000).toISOString(),
      updatedAt: new Date(TEST_NOW.getTime() - 60_000).toISOString(),
      expiresAt: new Date(TEST_NOW.getTime() + 5 * 60_000 + 30_000).toISOString(),
    };
    let spotRequests = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => {
        spotRequests += 1;
        return spotRequests === 1
          ? HttpResponse.json([expiring])
          : HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Unavailable'), { status: 503 });
      }),
    );

    renderWithProviders(<MapPage />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await searchAt(user);

    expect(await screen.findByText('Expiring Lane')).toBeInTheDocument();
    expect(screen.getByText(/5m left/)).toBeInTheDocument();
    const requestsAfterSearch = spotRequests;

    await advance(30_000);
    await waitFor(() => expect(spotRequests).toBeGreaterThan(requestsAfterSearch));

    await advance(90_000);
    expect(screen.getByText(/3m left/)).toBeInTheDocument();

    // Refreshes keep failing; the cached spot still leaves once its expiresAt passes.
    await advance(4 * 60_000);
    await waitFor(() => expect(screen.queryByText('Expiring Lane')).not.toBeInTheDocument());
    expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('0');
  });

  describe('a selected spot that leaves the results', () => {
    const goneMessage = 'The spot you selected is no longer listed. It may have expired or been taken.';

    afterEach(() => {
      act(() => {
        sonner.dismiss();
      });
    });

    function renderWithToaster() {
      return renderWithProviders(
        <>
          <MapPage />
          <AppToaster />
        </>,
      );
    }

    /** On the screen, and in the toaster's live region only: seen by everybody and heard once (PG-24). */
    async function expectSaidOnce() {
      const message = await screen.findByText(goneMessage);
      expect(message.closest('[data-sonner-toast]')).not.toBeNull();
      expect(message.closest('[aria-live]')).toHaveAttribute('aria-live', 'polite');
      expect(screen.getAllByText(goneMessage)).toHaveLength(1);
    }

    it('is announced when it expires', async () => {
      const expiring: PublicSpot = {
        ...spot,
        addressText: 'Expiring Lane',
        expiresAt: new Date(TEST_NOW.getTime() + 2 * 60_000).toISOString(),
      };
      let spotRequests = 0;
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, () => {
          spotRequests += 1;
          return spotRequests === 1
            ? HttpResponse.json([expiring])
            : HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Unavailable'), { status: 503 });
        }),
      );
      renderWithToaster();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await searchAt(user);
      await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
      expect(screen.queryByText(goneMessage)).not.toBeInTheDocument();

      await advance(2 * 60_000);

      await expectSaidOnce();
    });

    it('is announced when a refresh no longer returns it', async () => {
      let spotRequests = 0;
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, () => {
          spotRequests += 1;
          return HttpResponse.json(spotRequests === 1 ? [spot] : []);
        }),
      );
      renderWithToaster();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await searchAt(user);
      await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));

      await advance(30_000);

      await expectSaidOnce();
      expect(screen.queryByText(/Nearest other spot/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Show' })).not.toBeInTheDocument();
    });

    /** The chosen spot leaves the results, and three others stay: a far one, an own one and the nearest. */
    async function loseTheChosenSpot() {
      const at = (id: number, metresNorth: number, addressText: string, own = false): PublicSpot => ({
        ...spot,
        id: `0b8f6c3a-0000-0000-0000-0000000001${id}`,
        // One degree of latitude is 111.2 km.
        latitude: 41.5 + metresNorth / 111_195,
        longitude: 29.5,
        addressText,
        viewerOwnsSpot: own,
      });
      const chosen = at(10, 50, 'Chosen Street');
      const others = [at(13, 900, 'Far Street'), at(11, 100, 'Own Street', true), at(12, 240, 'Next Street')];
      let spotRequests = 0;
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, () => {
          spotRequests += 1;
          return HttpResponse.json(spotRequests === 1 ? [chosen, ...others] : others);
        }),
      );
      renderWithToaster();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await searchAt(user);
      await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
      expect(screen.getByTestId('selected-spot-preview')).toHaveTextContent('Chosen Street');

      await advance(30_000);

      await expectSaidOnce();
      return user;
    }

    it('names the nearest other spot, never the driver\'s own, and opens it (PG-24)', async () => {
      const user = await loseTheChosenSpot();
      expect(screen.getByText('Nearest other spot: 240 m')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Show' }));
      const preview = await screen.findByTestId('selected-spot-preview');
      expect(preview).toHaveTextContent('Next Street');
      expect(preview).not.toHaveFocus();
    });

    it('leads the keyboard from its button into the card of that spot (PG-24)', async () => {
      const user = await loseTheChosenSpot();
      screen.getByRole('button', { name: 'Show' }).focus();
      await user.keyboard('{Enter}');
      const preview = await screen.findByTestId('selected-spot-preview');
      expect(preview).toHaveTextContent('Next Street');
      expect(preview).toHaveFocus();
    });

    it('is no longer said once another place is chosen', async () => {
      const user = await loseTheChosenSpot();
      await user.click(screen.getByRole('button', { name: 'stub-select-first-spot' }));
      expect(await screen.findByTestId('selected-spot-preview')).toBeInTheDocument();

      // By itself it would stay for ten seconds, longer than this waits.
      await waitFor(() => expect(screen.queryByText(goneMessage)).not.toBeInTheDocument());
    });

    it('is not announced when the user searches somewhere that does not hold it', async () => {
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) =>
          HttpResponse.json(new URL(request.url).searchParams.get('lat') === '41.5' ? [spot] : []),
        ),
      );
      renderWithToaster();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await searchAt(user);
      await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));

      await openSearchOptions(user);
      const latitude = screen.getByLabelText('Latitude');
      await user.clear(latitude);
      await user.type(latitude, '41.6');
      await user.click(screen.getByRole('button', { name: 'Search nearby' }));

      await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('0'));
      expect(screen.queryByText(goneMessage)).not.toBeInTheDocument();
    });
  });

  it('keeps cached municipal results when a refetch fails, says so, and stops calling them live', async () => {
    const observedAt = new Date(TEST_NOW.getTime() - 60_000).toISOString();
    const facility = makeMunicipalFacility({
      id: 'fac-aging',
      displayName: 'Aging Municipal Lot',
      latitude: 41.5,
      longitude: 29.5,
      availableSpaces: 45,
      capacityTotal: 100,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      availabilitySource: 'istanbul-ispark-parks',
      contributingSourceKeys: ['istanbul-ispark-parks'],
      sourceLabel: 'Istanbul Buyuksehir Belediyesi / ISPARK',
      lastUpdatedAt: observedAt,
      availabilityObservationTimestamp: observedAt,
    });
    let facilityRequests = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => {
        facilityRequests += 1;
        return facilityRequests === 1
          ? HttpResponse.json([facility])
          : HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Unavailable'), { status: 503 });
      }),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await searchAt(user);
    await expectMunicipalFacilityLoaded('Aging Municipal Lot', '1');
    await user.click(screen.getByRole('button', { name: 'stub-select-first-facility' }));
    expect(await screen.findByTestId('municipal-occupancy-status')).toHaveTextContent(
      'Live occupancy · 1m ago',
    );

    await advance(30_000);
    // Selecting the marker collapsed the sheet, so its content is aria-hidden and inert. The phone
    // notice sits above the sheet: role queries, which skip aria-hidden subtrees, still find it.
    expect(screen.getByRole('region', { name: 'Search results' })).toHaveAttribute(
      'data-state',
      'collapsed',
    );
    const overlay = await screen.findByTestId('map-refresh-failed-overlay');
    expect(overlay).toHaveTextContent(
      "Couldn't refresh municipal parking. Occupancy shown may be out of date.",
    );
    expect(within(overlay).getByRole('button', { name: 'Try again' })).toBeVisible();
    // One notice on phones: the list inside the sheet does not repeat it.
    expect(screen.queryByTestId('municipal-refresh-failed')).not.toBeInTheDocument();
    expect(screen.getByTestId('municipal-facility-list')).toHaveTextContent('Aging Municipal Lot');
    expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent('1');

    const requestsBeforeRetry = facilityRequests;
    await user.click(within(overlay).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(facilityRequests).toBeGreaterThan(requestsBeforeRetry));

    await advance(14 * 60_000);
    expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent(
      'Live data temporarily out of date · 15m ago',
    );
    expect(screen.getByTestId('municipal-availability-copy')).not.toHaveTextContent('45 open');
  });
  it('does not poll municipal facilities while the municipal layer is hidden', async () => {
    let facilityRequests = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => {
        facilityRequests += 1;
        return HttpResponse.json([makeMunicipalFacility({ id: 'fac-hidden', displayName: 'Hidden Lot' })]);
      }),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await searchAt(user);
    await expectMunicipalFacilityLoaded('Hidden Lot', '1');

    await user.click(screen.getByTestId('map-layer-municipal'));
    expect(screen.getByTestId('map-layer-municipal')).toHaveAttribute('aria-pressed', 'false');
    const requestsWhenHidden = facilityRequests;

    await advance(2 * 60_000);
    expect(facilityRequests).toBe(requestsWhenHidden);
  });

  it('asks for no roadside parking while the municipal layer that shows it is hidden', async () => {
    const roadsideLatitudes: string[] = [];
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () =>
        HttpResponse.json([makeMunicipalFacility({ id: 'fac-layer', displayName: 'Layer Lot' })]),
      ),
      http.get(`${API_BASE}/parking/roadside/nearby`, ({ request }) => {
        roadsideLatitudes.push(new URL(request.url).searchParams.get('lat') ?? '');
        return HttpResponse.json([]);
      }),
    );

    renderWithProviders(<MapPage municipalDiscoveryEnabled />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await searchAt(user);
    await expectMunicipalFacilityLoaded('Layer Lot', '1');
    expect(roadsideLatitudes).toContain('41.5');

    await user.click(screen.getByTestId('map-layer-municipal'));
    await openSearchOptions(user);
    const latitude = screen.getByLabelText('Latitude');
    await user.clear(latitude);
    await user.type(latitude, '41.6');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
    await advance(2 * 60_000);

    expect(roadsideLatitudes).not.toContain('41.6');
  });
});

describe('MapPage searches where the user points the map', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json(parkingSessionLifecycleConfig),
      ),
      http.get(GEOCODING_URL, () => HttpResponse.json({ results: valiItems })),
    );
    stubGeolocation(UNANSWERED_GEOLOCATION);
  });

  /** One nearby spot around the centre with latitude `lat`; any other centre has none. */
  function serveSpotOnlyAt(lat: string) {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) =>
        HttpResponse.json(new URL(request.url).searchParams.get('lat') === lat ? [spot] : []),
      ),
    );
  }

  function locateAt(latitude: number, longitude: number) {
    stubGeolocation({
      getCurrentPosition: (success) =>
        success({ coords: { latitude, longitude } } as GeolocationPosition),
    });
  }

  async function searchPlaceInKarsiyaka(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText('Search location'), 'vali');
    await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.46,27.1'));
  }

  it('searches at a point picked on the map and leaves the sheet where it is', async () => {
    serveSpotOnlyAt('41.5');
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'stub-pick-center' }));

    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();
  });

  it('searches around the user when "Use my location" is pressed after another place', async () => {
    serveSpotOnlyAt('38.5');
    locateAt(38.5, 27.2);
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));
    await searchPlaceInKarsiyaka(user);
    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('0'));

    await user.click(screen.getByRole('button', { name: 'Use my location' }));

    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));
    expect(screen.getByText(/Near your current location/)).toBeInTheDocument();
  });

  it('sends the map back when "Use my location" finds the position it already had', async () => {
    serveSpotOnlyAt('38.5');
    locateAt(38.5, 27.2);
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2'));
    const requests = Number(screen.getByTestId('stub-recenter-request').textContent);

    // The user has panned away. The fix is the same, so the centre the map is given does not change.
    await user.click(screen.getByRole('button', { name: 'Use my location' }));

    await waitFor(() =>
      expect(screen.getByTestId('stub-recenter-request')).toHaveTextContent(String(requests + 1)),
    );
    expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2');
  });

  it('offers "Search this area" once the map settles away from the search, and searches there', async () => {
    serveSpotOnlyAt('39.9208');
    locateAt(38.5, 27.2);
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2'));

    await user.click(screen.getByRole('button', { name: 'stub-nudge-map' }));
    expect(screen.queryByRole('button', { name: 'Search this area' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'stub-pan-to-ankara' }));
    await user.click(await screen.findByRole('button', { name: 'Search this area' }));

    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));
    expect(screen.getByTestId('map-center')).toHaveTextContent('39.9208,32.8541');
    expect(screen.queryByRole('button', { name: 'Search this area' })).not.toBeInTheDocument();
  });

  describe('with a radius typed that cannot be read', () => {
    const separatorsMessage =
      'Search radius (metres): type the radius in metres without separators, for example 50000.';

    /** Counts the searches the page sends, with the radius each one asked for. */
    function countSearches() {
      const radii: (string | null)[] = [];
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
          radii.push(new URL(request.url).searchParams.get('radius'));
          return HttpResponse.json([]);
        }),
      );
      return radii;
    }

    async function typeRadius(user: ReturnType<typeof userEvent.setup>, typed: string) {
      await openSearchOptions(user);
      await user.type(screen.getByLabelText('Search radius (metres)'), typed);
      await user.click(screen.getByRole('button', { name: 'Close' }));
    }

    it('does not search a chosen place with the default radius instead', async () => {
      const radii = countSearches();
      renderWithProviders(<MapPage />);
      const user = userEvent.setup();
      await typeRadius(user, '50.000');

      await user.type(screen.getByLabelText('Search location'), 'vali');
      await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));

      // The form opens on the field's message, and nothing is searched until it is fixed.
      expect(await screen.findByText(separatorsMessage)).toBeInTheDocument();
      expect(radii).toEqual([]);

      // The field's name now holds its message too.
      const radius = screen.getByLabelText(/^Search radius \(metres\)/);
      await user.clear(radius);
      await user.type(radius, '50000');
      await user.click(screen.getByRole('button', { name: 'Close' }));
      await user.clear(screen.getByLabelText('Search location'));
      await user.type(screen.getByLabelText('Search location'), 'vali');
      await user.click(await screen.findByRole('option', { name: /Vali Nevzat Ayaz Lisesi/ }));
      await waitFor(() => expect(radii).toEqual(['50000']));
    });

    it('does not search around the saved home with the default radius instead', async () => {
      const radii = countSearches();
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, async () => {
          await held;
          return HttpResponse.json(smartReturnSettings);
        }),
      );
      renderWithProviders(<MapPage />, { initialEntries: ['/map?smartReturn=1'] });
      await typeRadius(userEvent.setup(), '50.000');

      answer();

      expect(await screen.findByText(separatorsMessage)).toBeInTheDocument();
      expect(radii).toEqual([]);
    });

    it('does not search this area with the default radius instead', async () => {
      const radii = countSearches();
      locateAt(38.5, 27.2);
      renderWithProviders(<MapPage />);
      const user = userEvent.setup();
      await waitFor(() => expect(radii).toEqual([null]));
      await typeRadius(user, '1,000');

      await user.click(screen.getByRole('button', { name: 'stub-pan-to-ankara' }));
      await user.click(await screen.findByRole('button', { name: 'Search this area' }));

      expect(await screen.findByText(separatorsMessage)).toBeInTheDocument();
      expect(radii).toEqual([null]);
    });

    it('does not search a point picked on the map with the default radius instead', async () => {
      const radii = countSearches();
      renderWithProviders(<MapPage />);
      const user = userEvent.setup();
      await typeRadius(user, '60000');

      await user.click(screen.getByRole('button', { name: 'stub-pick-center' }));

      expect(
        await screen.findByText('Search radius (metres): more than 0 and at most 50000.'),
      ).toBeInTheDocument();
      expect(radii).toEqual([]);
    });
  });

  it('measures "Search this area" against the visible map: a small drag at city zoom does not offer it', async () => {
    locateAt(38.5, 27.2);
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2'));

    // City zoom: the map shows about 20 km, so 2 km is a tenth of the view.
    stubView.widthMeters = 20_000;
    await user.click(screen.getByRole('button', { name: 'stub-pan-2km' }));
    expect(screen.queryByRole('button', { name: 'Search this area' })).not.toBeInTheDocument();

    // Street zoom: the same 2 km is well outside what was searched.
    stubView.widthMeters = 1_300;
    await user.click(screen.getByRole('button', { name: 'stub-pan-2km' }));
    expect(await screen.findByRole('button', { name: 'Search this area' })).toBeInTheDocument();

    // Panning back next to the searched centre takes the offer away again.
    await user.click(screen.getByRole('button', { name: 'stub-nudge-map' }));
    expect(screen.queryByRole('button', { name: 'Search this area' })).not.toBeInTheDocument();
  });

  it('does not offer "Search this area" while the map is still on its way to a new search centre', async () => {
    // WMAP-26: after sign-in the map settles once where it started, the fallback centre, before it
    // reaches the located one. The page moved it; the user did not.
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
    locateAt(38.5, 27.2);
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2'));

    await user.click(screen.getByRole('button', { name: 'stub-settle-2km-away' }));
    expect(screen.queryByRole('button', { name: 'Search this area' })).not.toBeInTheDocument();

    // Once the map has reached the centre, a move away that the page makes counts: a result far off
    // that the list shows on the map.
    await user.click(screen.getByRole('button', { name: 'stub-settle-at-center' }));
    await user.click(screen.getByRole('button', { name: 'stub-settle-2km-away' }));
    expect(await screen.findByRole('button', { name: 'Search this area' })).toBeInTheDocument();
  });

  it('offers "Search this area" for a move of the user before the map has reached the search centre', async () => {
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
    locateAt(38.5, 27.2);
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2'));

    await user.click(screen.getByRole('button', { name: 'stub-pan-2km' }));
    expect(await screen.findByRole('button', { name: 'Search this area' })).toBeInTheDocument();
  });

  it('does not take a settle on the way to the next search centre for a move away from it', async () => {
    // The map reached the located centre; a place search then moves the search to Karşıyaka, and
    // the map settles once near where it was, on its way there.
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
    locateAt(38.5, 27.2);
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2'));
    await user.click(screen.getByRole('button', { name: 'stub-settle-at-center' }));

    await searchPlaceInKarsiyaka(user);
    await user.click(screen.getByRole('button', { name: 'stub-settle-at-located-point' }));
    expect(screen.queryByRole('button', { name: 'Search this area' })).not.toBeInTheDocument();

    // There, a move away that the page makes counts again.
    await user.click(screen.getByRole('button', { name: 'stub-settle-at-center' }));
    await user.click(screen.getByRole('button', { name: 'stub-settle-2km-away' }));
    expect(await screen.findByRole('button', { name: 'Search this area' })).toBeInTheDocument();
  });

  it('offers "Search this area" after a search at coordinates the map already shows', async () => {
    // The map follows coordinates typed into the search options before they are searched, so it
    // stands at the new centre when "Search nearby" is pressed, and nothing moves it then.
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
    locateAt(38.5, 27.2);
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2'));
    await user.click(screen.getByRole('button', { name: 'stub-settle-at-center' }));

    await openSearchOptions(user);
    await user.clear(screen.getByLabelText('Latitude'));
    await user.type(screen.getByLabelText('Latitude'), '38.6');
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.6,27.2'));
    await user.click(screen.getByRole('button', { name: 'stub-settle-at-center' }));
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Search this area' })).not.toBeInTheDocument(),
    );

    // A result far off that the list shows on the map: the page moves the map away from there.
    await user.click(screen.getByRole('button', { name: 'stub-settle-2km-away' }));
    expect(await screen.findByRole('button', { name: 'Search this area' })).toBeInTheDocument();
  });

  it('takes the map for standing at a new search centre only by the stricter of two settles\' measures', async () => {
    // WEBX-07 (WMAP-26): a settle before a search counts as the map standing at the new centre when
    // it lay within the smaller of the two settles' distance thresholds. Here it lay 2 km off: near
    // for the wide view it was measured in (3 km), far for the street view that follows (250 m).
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
    locateAt(38.5, 27.2);
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2'));
    await user.click(screen.getByRole('button', { name: 'stub-settle-at-center' }));

    await openSearchOptions(user);
    await user.clear(screen.getByLabelText('Latitude'));
    await user.type(screen.getByLabelText('Latitude'), '38.6');
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.6,27.2'));
    stubView.widthMeters = 20_000;
    await user.click(screen.getByRole('button', { name: 'stub-settle-2km-away' }));
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Search this area' })).not.toBeInTheDocument(),
    );

    // The page settles the map there again, now at street zoom: the map on its way, not a move away.
    stubView.widthMeters = 1_300;
    await user.click(screen.getByRole('button', { name: 'stub-settle-2km-away' }));
    expect(screen.queryByRole('button', { name: 'Search this area' })).not.toBeInTheDocument();

    // The other way round: a settle in a wide view, 11 km off, follows that street-zoom settle. By the
    // wide view's measure (3 km) the street-zoom settle stood at the centre; by the stricter one
    // (250 m) it did not, so this is still the map on its way.
    stubView.widthMeters = 20_000;
    await user.click(screen.getByRole('button', { name: 'stub-settle-at-located-point' }));
    expect(screen.queryByRole('button', { name: 'Search this area' })).not.toBeInTheDocument();
    stubView.widthMeters = 1_300;

    // Once it has stood at the centre, the same move away counts.
    await user.click(screen.getByRole('button', { name: 'stub-settle-at-center' }));
    await user.click(screen.getByRole('button', { name: 'stub-settle-2km-away' }));
    expect(await screen.findByRole('button', { name: 'Search this area' })).toBeInTheDocument();
  });

  it('brings a result into view each time "show on map" is pressed in the list', async () => {
    const desktop = stubDesktopQuery(true);
    try {
      serveSpotOnlyAt('38.5');
      locateAt(38.5, 27.2);
      renderWithProviders(<MapPage />);
      const user = userEvent.setup();
      const showOnMap = await screen.findByRole('button', { name: 'Show Stub Address 7 on map' });

      await user.click(showOnMap);
      const first = screen.getByTestId('stub-result-focus').textContent ?? '';
      expect(first).toMatch(/^41\.51,29\.51#\d+$/);

      // Already selected, and the user has panned away again: the map still goes back to it.
      await user.click(showOnMap);
      expect(screen.getByTestId('stub-result-focus')).toHaveTextContent(/^41\.51,29\.51#\d+$/);
      expect(screen.getByTestId('stub-result-focus')).not.toHaveTextContent(first);
    } finally {
      desktop.restore();
    }
  });

  it('never gives the map an out-of-range centre typed into the coordinate form', async () => {
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await openSearchOptions(user);

    await user.type(screen.getByLabelText('Latitude'), '91');
    await user.type(screen.getByLabelText('Longitude'), '27');

    expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
  });

  it('keeps the place the user chose when the first location answer arrives late', async () => {
    serveSpotOnlyAt('38.46');
    let answerLocation: PositionCallback | undefined;
    stubGeolocation({
      getCurrentPosition: (success) => {
        answerLocation = success;
      },
    });
    renderWithProviders(<MapPage />);
    const user = userEvent.setup();
    await searchPlaceInKarsiyaka(user);

    act(() => answerLocation?.({ coords: { latitude: 38.5, longitude: 27.2 } } as GeolocationPosition));

    expect(screen.getByTestId('map-center')).toHaveTextContent('38.46,27.1');
    expect(screen.getByText('Near Vali Nevzat Ayaz Lisesi')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));
  });

  describe('while "Use my location" waits for its answer (WM-2)', () => {
    /** The page with a refused first position, then a pressed "Use my location" the test answers. */
    async function pressLocateAndWait() {
      const answer: { fix: () => void; fail: () => void } = { fix: () => undefined, fail: () => undefined };
      let asked = 0;
      stubGeolocation({
        getCurrentPosition: (success, error) => {
          asked += 1;
          if (asked === 1) {
            error?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError);
            return;
          }
          answer.fix = () => success({ coords: { latitude: 38.5, longitude: 27.2 } } as GeolocationPosition);
          answer.fail = () => error?.({ code: 2, PERMISSION_DENIED: 1 } as GeolocationPositionError);
        },
      });
      serveSpotOnlyAt('38.46');
      renderWithProviders(<MapPage />);
      const user = userEvent.setup();
      await screen.findByText(/Location permission was not granted/);
      const locate = screen.getByRole('button', { name: 'Use my location' });
      await user.click(locate);
      // Not `disabled`: it keeps the keyboard, and a second press asks for nothing.
      expect(locate).toHaveAttribute('aria-disabled', 'true');
      expect(locate).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(asked).toBe(2);
      return { answer, user };
    }

    it('keeps the place the user chose meanwhile, and the button works again', async () => {
      const { answer, user } = await pressLocateAndWait();
      await searchPlaceInKarsiyaka(user);

      act(() => answer.fix());

      expect(screen.getByRole('button', { name: 'Use my location' })).not.toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByTestId('map-center')).toHaveTextContent('38.46,27.1');
      expect(screen.getByText('Near Vali Nevzat Ayaz Lisesi')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));

      // The next press is a new question.
      await user.click(screen.getByRole('button', { name: 'Use my location' }));
      act(() => answer.fix());
      await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2'));
    });

    it('says nothing about a position that fails after a point picked on the map', async () => {
      const { answer, user } = await pressLocateAndWait();
      await user.click(screen.getByRole('button', { name: 'stub-pick-center' }));

      act(() => answer.fail());

      expect(screen.getByRole('button', { name: 'Use my location' })).not.toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');
      expect(screen.queryByText(/We could not determine your location/)).not.toBeInTheDocument();
    });
  });

  describe('a typed search that is still on its way (WM-17)', () => {
    async function submitAndHold(user: ReturnType<typeof userEvent.setup>) {
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.get(GEOCODING_URL, async () => {
          await held;
          return HttpResponse.json({ results: [valiItems[0]] });
        }),
      );
      await user.type(await screen.findByLabelText('Search location'), 'vali{Enter}');
      return async () => {
        answer();
        await act(() => wait(80));
      };
    }

    it.each([
      ['phone', 390, 844],
      ['desktop', 1280, 800],
    ])('does not move the map after the user has picked a point on it (%s)', async (_, width, height) => {
      const size = stubWindowSize(width, height);
      try {
        serveSpotOnlyAt('41.5');
        renderWithProviders(<MapPage />);
        const user = userEvent.setup();
        const answer = await submitAndHold(user);
        await user.click(screen.getByRole('button', { name: 'stub-pick-center' }));

        await answer();

        expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');
      } finally {
        size.restore();
      }
    });

    it('does not move the map after the user has asked for their own position', async () => {
      serveSpotOnlyAt('38.5');
      renderWithProviders(<MapPage />, { initialEntries: ['/map?lat=41.5&lng=29.5'] });
      const user = userEvent.setup();
      const answer = await submitAndHold(user);
      locateAt(38.5, 27.2);
      await user.click(screen.getByRole('button', { name: 'Use my location' }));

      await answer();

      expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2');
    });

    it('moves the map when it was asked after the position, which came first', async () => {
      serveSpotOnlyAt('38.46');
      let fix: () => void = () => undefined;
      stubGeolocation({
        getCurrentPosition: (success) => {
          fix = () => success({ coords: { latitude: 38.5, longitude: 27.2 } } as GeolocationPosition);
        },
      });
      renderWithProviders(<MapPage />, { initialEntries: ['/map?lat=41.5&lng=29.5'] });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Use my location' }));
      const answer = await submitAndHold(user);
      act(() => fix());

      await answer();

      expect(screen.getByTestId('map-center')).toHaveTextContent('38.46,27.1');
    });
  });

  it('keeps a chosen place in the URL without a history entry, and never the device position', async () => {
    serveSpotOnlyAt('38.46');
    locateAt(38.5, 27.2);
    const { router } = renderWithProviders(<MapPage />, { initialEntries: ['/map'] });
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2'));
    expect(router.state.location.search).toBe('');

    await searchPlaceInKarsiyaka(user);

    await waitFor(() =>
      expect(router.state.location.search).toBe('?lat=38.46&lng=27.1&place=Vali+Nevzat+Ayaz+Lisesi'),
    );
    expect(router.state.historyAction).toBe('REPLACE');

    // Back at the device position: the coordinates leave the URL again.
    await user.click(screen.getByRole('button', { name: 'Use my location' }));

    await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.5,27.2'));
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('keeps the device position out of the URL when only the radius is typed', async () => {
    serveSpotOnlyAt('38.5');
    locateAt(38.5, 27.2);
    const { router } = renderWithProviders(<MapPage />, { initialEntries: ['/map'] });
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));

    await openSearchOptions(user);
    await user.type(screen.getByLabelText('Search radius (metres)'), '2000');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));

    await waitFor(() => expect(router.state.location.search).toBe('?radius=2000'));
    expect(screen.getByText('Near your current location')).toBeInTheDocument();
  });

  describe('the search centre line in Turkish', () => {
    it.each([
      ['the device position', '/map', 'Mevcut konumunuzun yakını'],
      ['a map point', '/map?lat=41.5&lng=29.5', 'Seçilen harita noktasının yakını'],
      ['a place, which keeps its own casing', '/map?lat=41.5&lng=29.5&place=%C3%A7ar%C5%9F%C4%B1', 'çarşı yakını'],
    ])('starts with a capital letter for %s', async (_, entry, line) => {
      serveSpotOnlyAt('41.5');
      locateAt(41.5, 29.5);
      await withLocale('tr');
      try {
        renderWithProviders(<MapPage />, { initialEntries: [entry] });
        expect(await screen.findByText(line)).toBeInTheDocument();
      } finally {
        await withLocale('en');
      }
    });
  });

  it('opens the map the URL describes, without asking for the device position', async () => {
    serveSpotOnlyAt('41.5');
    const getCurrentPosition = vi.fn();
    stubGeolocation({ getCurrentPosition });
    const search = `?lat=41.5&lng=29.5&place=Bornova&sort=newest&legal=1&spot=${spot.id}`;

    const { router } = renderWithProviders(<MapPage />, { initialEntries: [`/map${search}`] });

    expect(screen.getByTestId('map-center')).toHaveTextContent('41.5,29.5');
    expect(screen.getByText('Near Bornova')).toBeInTheDocument();
    // The selected spot's preview, over a sheet that stays down for it.
    expect(await screen.findByRole('link', { name: 'View spot details' })).toHaveAttribute(
      'href',
      `/spots/${spot.id}`,
    );
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(router.state.location.search).toBe(search);

    // Sort and filter came with the URL too.
    await user_expandSheet();
    expect(screen.getByRole('combobox', { name: 'Sort' })).toHaveValue('newest');
    expect(screen.getByRole('button', { name: 'Legal only' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('drops a selection from the URL once the results for the search do not hold it', async () => {
    serveSpotOnlyAt('41.5');
    const { router } = renderWithProviders(<MapPage />, {
      initialEntries: ['/map?lat=41.5&lng=29.5&spot=gone'],
    });
    // On a phone the sheet waits under the preview that is expected.
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();

    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));

    await waitFor(() => expect(router.state.location.search).toBe('?lat=41.5&lng=29.5'));
    expect(screen.queryByRole('link', { name: 'View spot details' })).not.toBeInTheDocument();
    // No preview is coming, so the results open as they do after any search.
    expect(screen.getByRole('button', { name: /Search results, half/ })).toBeInTheDocument();
  });

  it('opens the results of a located search that does not hold the spot the URL named', async () => {
    serveSpotOnlyAt('38.5');
    locateAt(38.5, 27.2);
    const { router } = renderWithProviders(<MapPage />, { initialEntries: ['/map?spot=gone'] });

    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));

    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(screen.getByRole('button', { name: /Search results, half/ })).toBeInTheDocument();
  });

  const refused: Partial<Geolocation> = {
    getCurrentPosition: (_success, error) =>
      error?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError),
  };
  it.each([
    ['a spot', 'spot', refused, /Location permission was not granted, so parking around/],
    ['a facility', 'facility', refused, /Location permission was not granted, so parking around/],
    [
      'a spot, in a browser without a location service,',
      'spot',
      undefined,
      /Geolocation is not available in this browser, so parking around/,
    ],
  ])(
    'gives up %s the URL named when the default centre searched without a position does not hold it',
    async (_what, key, geolocation, message) => {
      const searchedLatitudes: string[] = [];
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
          searchedLatitudes.push(new URL(request.url).searchParams.get('lat') ?? '');
          return HttpResponse.json([spot]);
        }),
        http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
        http.get(`${API_BASE}/parking/roadside/nearby`, () => HttpResponse.json([])),
      );
      stubGeolocation(geolocation);
      const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
        initialEntries: [`/map?${key}=gone`],
      });

      expect(await screen.findByText(message)).toBeInTheDocument();
      await waitFor(() => expect(router.state.location.search).toBe(''));
      expect(searchedLatitudes).toEqual(['38.4237']);
      // The search on mount is quiet itself. The sheet stayed down for the named selection's preview,
      // which will not come, so it opens: the rule for a selection the URL named and its answer does
      // not hold, as on `api`.
      expect(screen.getByRole('button', { name: /Search results, half/ })).toBeInTheDocument();
    },
  );

  async function user_expandSheet() {
    await userEvent.setup().click(screen.getByRole('button', { name: /Search results, collapsed/ }));
  }
});

describe('MapPage asks for roadside rows only where the server publishes them', () => {
  const kerb = {
    id: 'seg-kerb',
    displayName: 'Kerb Row',
    district: null,
    neighborhood: null,
    address: null,
    latitude: 38.4201,
    longitude: 27.1401,
    capacityTotal: 12,
    availableSpaces: null,
    sourceAgeClassification: null,
    attribution: null,
    legalStatusUnknown: true,
    updatedAt: null,
  };
  const lot = makeMunicipalFacility({
    id: 'fac-lot',
    displayName: 'Lot Row',
    latitude: 38.42,
    longitude: 27.14,
  });

  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json(parkingSessionLifecycleConfig),
      ),
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
    );
    stubGeolocation(UNANSWERED_GEOLOCATION);
  });

  afterEach(async () => {
    await clearUserSessionQueries(runtime.queryClient);
    resetAuth(runtime);
    restoreGeolocation();
  });

  /** The facilities answer, with the publication header when `published` is a value. */
  function serveFacilities(published: 'true' | 'false' | null, facilities = [lot]) {
    const latitudes: string[] = [];
    server.use(
      http.get(`${API_BASE}/parking/facilities/nearby`, ({ request }) => {
        latitudes.push(new URL(request.url).searchParams.get('lat') ?? '');
        return HttpResponse.json(
          facilities,
          published === null ? undefined : { headers: { 'X-Parkio-Roadside-Published': published } },
        );
      }),
    );
    return latitudes;
  }

  function serveRoadside(answerDelayMs = 0) {
    const latitudes: string[] = [];
    server.use(
      http.get(`${API_BASE}/parking/roadside/nearby`, async ({ request }) => {
        latitudes.push(new URL(request.url).searchParams.get('lat') ?? '');
        if (answerDelayMs > 0) await delay(answerDelayMs);
        return HttpResponse.json([kerb]);
      }),
    );
    return latitudes;
  }

  it('sends no roadside request in a tab whose server says roadside rows are not published', async () => {
    const facilityLatitudes = serveFacilities('false');
    const roadsideLatitudes = serveRoadside();
    renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14'],
    });
    const user = userEvent.setup();
    await expectMunicipalFacilityLoaded('Lot Row', '1');

    // A second search in the same tab asks for facilities again, and still not for roadside rows.
    await openSearchOptions(user);
    const latitude = screen.getByLabelText('Latitude');
    await user.clear(latitude);
    await user.type(latitude, '38.43');
    await user.click(screen.getByRole('button', { name: 'Search nearby' }));
    await waitFor(() => expect(facilityLatitudes).toContain('38.43'));
    await expectMunicipalFacilityLoaded('Lot Row', '1');

    expect(roadsideLatitudes).toEqual([]);
    expect(screen.queryByText('Kerb Row')).not.toBeInTheDocument();
  });

  it('asks for roadside rows once the facilities answer says they are published', async () => {
    serveFacilities('true');
    const roadsideLatitudes = serveRoadside();
    renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14'],
    });

    await expectMunicipalFacilityLoaded('Kerb Row', '2');
    expect(roadsideLatitudes).toEqual(['38.42']);
  });

  it('asks for roadside rows as before when the facilities answer carries no flag (an older server)', async () => {
    serveFacilities(null);
    const roadsideLatitudes = serveRoadside();
    renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14'],
    });

    await expectMunicipalFacilityLoaded('Kerb Row', '2');
    expect(roadsideLatitudes).toEqual(['38.42']);
  });

  it.each([
    ['its page and "I parked here"', { sourceListDate: '2022-11-25' }, 1],
    ['neither, where an older server has no page for it', {}, 0],
  ])('leads from the card of a street to %s (PG-23)', async (_, added, ways) => {
    serveFacilities('true', []);
    server.use(
      http.get(`${API_BASE}/parking/roadside/nearby`, () => HttpResponse.json([{ ...kerb, ...added }])),
    );
    renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14'],
    });
    await expectMunicipalFacilityLoaded('Kerb Row', '1');
    await userEvent.setup().click(screen.getByRole('button', { name: 'stub-select-first-facility' }));

    const card = within(await screen.findByTestId('selected-municipal-facility-preview'));
    expect(card.queryAllByTestId('municipal-facility-view-details').map((link) => link.getAttribute('href'))).toEqual(
      Array.from({ length: ways }, () => '/facilities/seg-kerb'),
    );
    expect(card.queryAllByTestId('park-here-at-facility')).toHaveLength(ways);
    // The way to an outside map needs no page.
    expect(card.getByTestId('municipal-facility-open-in-maps')).toBeInTheDocument();
  });

  it('keeps a roadside-only source filter from the URL when the facilities answer comes first', async () => {
    serveFacilities('true');
    // Slower than the facilities answer, which holds no roadside row.
    serveRoadside(150);
    const linked = new URLSearchParams({
      lat: '38.42',
      lng: '27.14',
      municipalSources: 'İZELMAN roadside',
    });
    const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: [`/map?${linked.toString()}`],
    });

    await expectMunicipalFacilityLoaded('Kerb Row', '1');
    expect(screen.queryByText('Lot Row')).not.toBeInTheDocument();
    expect(new URLSearchParams(router.state.location.search).getAll('municipalSources')).toEqual([
      'İZELMAN roadside',
    ]);
  });

  function kerbs(count: number) {
    return Array.from({ length: count }, (_, index) => ({
      ...kerb,
      id: `seg-${index}`,
      displayName: `Kerb ${index}`,
      latitude: 38.4202 + index * 0.0001,
    }));
  }

  it('counts and sums up every listed row, and names each list that was cut at its own limit', async () => {
    // 50 facilities, under their limit of 100, and 50 roadside rows, at theirs.
    serveFacilities(
      'true',
      Array.from({ length: 50 }, (_, index) =>
        makeMunicipalFacility({
          id: `fac-${index}`,
          displayName: `Lot ${index}`,
          latitude: 38.43 + index * 0.0001,
          longitude: 27.14,
        }),
      ),
    );
    server.use(http.get(`${API_BASE}/parking/roadside/nearby`, () => HttpResponse.json(kerbs(50))));
    renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14'],
    });

    await expectMunicipalFacilityLoaded('Kerb 0', '100');
    expect(screen.getByTestId('municipal-facility-count')).toHaveTextContent('100 facilities');
    expect(screen.getByTestId('municipal-occupancy-summary')).toHaveTextContent(/^Facilities: 100 ·/);
    // The facilities were not cut, so the list does not say they were.
    expect(screen.queryByTestId('municipal-results-capped')).not.toBeInTheDocument();
    expect(screen.getByTestId('municipal-roadside-capped')).toHaveTextContent(
      'Showing the nearest 50 roadside parking areas.',
    );
  });

  it('lists facilities and roadside rows together by distance from the search centre', async () => {
    serveFacilities('true', [
      makeMunicipalFacility({ id: 'fac-far', displayName: 'Far Lot', latitude: 38.43, longitude: 27.14 }),
    ]);
    server.use(
      http.get(`${API_BASE}/parking/roadside/nearby`, () =>
        HttpResponse.json([{ ...kerb, displayName: 'Near Kerb', latitude: 38.4201 }]),
      ),
    );
    renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14'],
    });

    await expectMunicipalFacilityLoaded('Near Kerb', '2');
    const rows = within(screen.getByTestId('municipal-facility-list')).getAllByTestId(
      'municipal-facility-result',
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Near Kerb'),
      expect.stringContaining('Far Lot'),
    ]);
  });

  it('says that roadside rows come only from 5 km when the facility radius is wider', async () => {
    serveFacilities('true');
    const roadsideLatitudes = serveRoadside();
    renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14'],
    });
    const user = userEvent.setup();
    await expectMunicipalFacilityLoaded('Kerb Row', '2');
    expect(screen.queryByTestId('municipal-roadside-radius')).not.toBeInTheDocument();

    await user.selectOptions(screen.getByTestId('municipal-radius-select'), '10000');
    expect(await screen.findByTestId('municipal-roadside-radius')).toHaveTextContent(
      'Roadside parking areas are shown within 5 km only.',
    );
    expect(roadsideLatitudes.length).toBeGreaterThan(0);
  });

  it('shows no roadside marker on the map while the facility list itself failed', async () => {
    server.use(
      http.get(`${API_BASE}/parking/facilities/nearby`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'boom'), { status: 500 }),
      ),
    );
    // A tab that already knows roadside rows are published asks for them at once.
    sessionStorage.setItem('parkio.roadsidePublished', 'true');
    const roadsideLatitudes = serveRoadside();
    renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14'],
    });

    expect(await screen.findByTestId('municipal-facility-error')).toBeInTheDocument();
    expect(roadsideLatitudes).toEqual(['38.42']);
    await waitFor(() =>
      expect(
        runtime.queryClient
          .getQueriesData({ queryKey: parkingKeys.roadsideNearbyRoot() })
          .some(([, rows]) => Array.isArray(rows) && rows.length === 1),
      ).toBe(true),
    );
    expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent('0');
  });
});

describe('MapPage takes a favourite or recommended place outside the results to the map (WMAP-18)', () => {
  const favourite = makeMunicipalFacility({
    id: '0b8f6c3a-0000-4000-8000-0000000000f1',
    displayName: 'Favourite Lot',
    latitude: 38.46,
    longitude: 27.2,
  });
  const nearbyLot = makeMunicipalFacility({
    id: '0b8f6c3a-0000-4000-8000-0000000000f2',
    displayName: 'Nearby Lot',
    latitude: 38.42,
    longitude: 27.14,
  });
  const farSpot: PublicSpot = { ...spot, id: '0b8f6c3a-0000-4000-8000-0000000000f3', latitude: 38.47, longitude: 27.21, addressText: 'Far Street 9' };
  const facilityLatitudes: string[] = [];
  const spotLatitudes: string[] = [];

  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    facilityLatitudes.length = 0;
    spotLatitudes.length = 0;
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json(parkingSessionLifecycleConfig),
      ),
      // Each answer holds what lies around its centre: the favourite and the far spot only far out.
      http.get(`${API_BASE}/parking/facilities/nearby`, ({ request }) => {
        const lat = new URL(request.url).searchParams.get('lat') ?? '';
        facilityLatitudes.push(lat);
        return HttpResponse.json(Number(lat) > 38.45 ? [favourite] : [nearbyLot], {
          headers: { 'X-Parkio-Roadside-Published': 'false' },
        });
      }),
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        const lat = new URL(request.url).searchParams.get('lat') ?? '';
        spotLatitudes.push(lat);
        return HttpResponse.json(Number(lat) > 38.45 ? [farSpot] : [spot]);
      }),
    );
    stubGeolocation(UNANSWERED_GEOLOCATION);
  });

  afterEach(async () => {
    await clearUserSessionQueries(runtime.queryClient);
    resetAuth(runtime);
    restoreGeolocation();
  });

  it('moves the map to a favourite car park the results do not hold, searches there and selects it', async () => {
    assistantPicks.favouriteFacilityId = favourite.id;
    // The picker offers a car park once its details have loaded.
    runtime.queryClient.setQueryData(parkingKeys.municipalFacility(favourite.id), favourite);
    renderWithProviders(<MapPage municipalDiscoveryEnabled smartParkingAssistantEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14'],
    });
    const user = userEvent.setup();
    expect(await screen.findByText('Nearby Lot')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'stub-favourite-parking' }));

    expect(await screen.findByTestId('selected-municipal-facility-preview')).toHaveTextContent('Favourite Lot');
    expect(screen.getByTestId('map-center')).toHaveTextContent('38.46,27.2');
    expect(facilityLatitudes.at(-1)).toBe('38.46');
    // It stays selected once that search has answered.
    await waitFor(() => expect(screen.getAllByText('Favourite Lot').length).toBeGreaterThan(1));
    expect(screen.getByTestId('selected-municipal-facility-preview')).toBeInTheDocument();
  });

  it('names the place it searches around after a favourite car park without a name, by its source', async () => {
    const nameless = { ...favourite, displayName: null, addressText: null };
    assistantPicks.favouriteFacilityId = nameless.id;
    runtime.queryClient.setQueryData(parkingKeys.municipalFacility(nameless.id), nameless);
    renderWithProviders(<MapPage municipalDiscoveryEnabled smartParkingAssistantEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14'],
    });
    expect(await screen.findByText('Nearby Lot')).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: 'stub-favourite-parking' }));

    // Known from OpenStreetMap alone.
    expect(await screen.findByText('Near Car park')).toBeInTheDocument();
  });

  it('keeps a favourite car park selected that the facility filters leave out of the list', async () => {
    // Live numbers with free spaces pass the "available" filter; the favourite, without numbers, does not.
    const liveLot = makeMunicipalFacility({
      ...nearbyLot,
      displayName: 'Live Lot',
      availableSpaces: 12,
      availabilityFreshness: 'LIVE',
      availabilityObservationTimestamp: new Date().toISOString(),
    });
    const fullFavourite = favourite;
    assistantPicks.favouriteFacilityId = fullFavourite.id;
    runtime.queryClient.setQueryData(parkingKeys.municipalFacility(fullFavourite.id), fullFavourite);
    server.use(
      http.get(`${API_BASE}/parking/facilities/nearby`, ({ request }) => {
        const lat = new URL(request.url).searchParams.get('lat') ?? '';
        facilityLatitudes.push(lat);
        return HttpResponse.json(Number(lat) > 38.45 ? [fullFavourite] : [liveLot], {
          headers: { 'X-Parkio-Roadside-Published': 'false' },
        });
      }),
    );
    renderWithProviders(<MapPage municipalDiscoveryEnabled smartParkingAssistantEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14&municipalAvailability=available'],
    });
    const user = userEvent.setup();
    expect(await screen.findByText('Live Lot')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'stub-favourite-parking' }));

    await waitFor(() => expect(facilityLatitudes.at(-1)).toBe('38.46'));
    // The answer is in, with the favourite left out of the filtered list: its card stays open.
    await waitFor(() => expect(screen.queryByText('Live Lot')).not.toBeInTheDocument());
    expect(screen.getByTestId('selected-municipal-facility-preview')).toHaveTextContent('Favourite Lot');
    expect(stubMapProps.last).toMatchObject({ carParks: [favourite.id], chosenCarPark: favourite.id });
  });

  it('selects a favourite car park the results hold where it is, without a new search', async () => {
    assistantPicks.favouriteFacilityId = nearbyLot.id;
    runtime.queryClient.setQueryData(parkingKeys.municipalFacility(nearbyLot.id), nearbyLot);
    renderWithProviders(<MapPage municipalDiscoveryEnabled smartParkingAssistantEnabled />, {
      initialEntries: ['/map?lat=38.42&lng=27.14'],
    });
    const user = userEvent.setup();
    expect(await screen.findByText('Nearby Lot')).toBeInTheDocument();
    const searches = facilityLatitudes.length;

    await user.click(screen.getByRole('button', { name: 'stub-favourite-parking' }));

    expect(await screen.findByTestId('selected-municipal-facility-preview')).toHaveTextContent('Nearby Lot');
    expect(screen.getByTestId('map-center')).toHaveTextContent('38.42,27.14');
    expect(facilityLatitudes).toHaveLength(searches);
  });

  it('moves the map to a recommended spot outside the nearby list, searches there and selects it', async () => {
    assistantPicks.candidate = {
      id: 'cand-far',
      channel: 'COMMUNITY_SPOT',
      refId: farSpot.id,
      title: 'Far Street 9',
      latitude: farSpot.latitude,
      longitude: farSpot.longitude,
      distanceMeters: 900,
      baselineOrder: 0,
      reasons: [],
    };
    server.use(
      http.get(`${API_BASE}/parking/recommendations`, () => HttpResponse.json({}, { status: 503 })),
      http.post(`${API_BASE}/parking/recommendations`, () => HttpResponse.json({}, { status: 503 })),
    );
    renderWithProviders(<MapPage municipalDiscoveryEnabled smartParkingAssistantEnabled />, {
      initialEntries: ['/map?destLat=38.42&destLng=27.14&destLabel=Konak&destSource=GEOCODING'],
    });
    const user = userEvent.setup();
    await waitFor(() => expect(spotLatitudes).toContain('38.42'));

    await user.click(await screen.findByRole('button', { name: 'stub-recommended-place' }));

    expect(screen.getByTestId('map-center')).toHaveTextContent('38.47,27.21');
    await waitFor(() => expect(spotLatitudes.at(-1)).toBe('38.47'));
    expect(await screen.findByTestId('selected-spot-preview')).toHaveTextContent('Far Street 9');
  });

  // The server lists İZUM's own record of the same car park, which has another id, instead of a saved one of
  // the city's list. Under the saved id it answers with that record all the same.
  describe('of which the list holds another record', () => {
    const GONE = 'The place you selected is no longer listed. You can choose another one.';
    const UNREAD = "The place you selected can't be shown right now. You can choose another one from the list.";
    const ABOUT_IT = expect.stringMatching(/^The place you selected/);
    const ADDRESS = `/map?lat=38.46&lng=27.2&facility=${favourite.id}`;
    const listed = { ...favourite, id: '0b8f6c3a-0000-4000-8000-0000000000f4' };
    let details: () => Response;
    let asked = 0;

    beforeEach(() => {
      asked = 0;
      details = () => HttpResponse.json(favourite);
      server.use(
        http.get(`${API_BASE}/parking/facilities/nearby`, ({ request }) =>
          HttpResponse.json(Number(new URL(request.url).searchParams.get('lat')) > 38.45 ? [listed] : [nearbyLot], {
            headers: { 'X-Parkio-Roadside-Published': 'false' },
          }),
        ),
        http.get(`${API_BASE}/parking/facilities/${favourite.id}`, () => {
          asked += 1;
          return details();
        }),
      );
    });

    const refused = (status: number) => HttpResponse.json(apiErrorBody('SERVER_CODE', 'Server text'), { status });
    const card = () => screen.queryByTestId('selected-municipal-facility-preview');

    /** Picks it as the bar does, which offers it once `record` has loaded, and waits for the list around it. */
    async function pick({ by = 'keyboard', record = favourite, readAt = Date.now() } = {}) {
      assistantPicks.favouriteFacilityId = favourite.id;
      runtime.queryClient.setQueryData(parkingKeys.municipalFacility(favourite.id), record, { updatedAt: readAt });
      const view = renderWithProviders(<MapPage municipalDiscoveryEnabled smartParkingAssistantEnabled />, {
        initialEntries: ['/map?lat=38.42&lng=27.14'],
      });
      expect(await screen.findByText('Nearby Lot')).toBeInTheDocument();
      const user = userEvent.setup();
      const row = screen.getByRole('button', { name: 'stub-favourite-parking' });
      if (by === 'mouse') {
        await user.click(row);
      } else {
        act(() => row.focus());
        await user.keyboard('{Enter}');
      }
      await waitFor(() => expect(screen.queryByText('Nearby Lot')).not.toBeInTheDocument());
      return { ...view, user };
    }

    it('shows the card and the marker of the chosen one, alone at its place, until the card is closed', async () => {
      const { router, user } = await pick();

      expect(card()).toHaveTextContent('Favourite Lot');
      expect(stubMapProps.last).toMatchObject({ carParks: [favourite.id], chosenCarPark: favourite.id });
      await waitFor(() => expect(router.state.location.search).toContain(`facility=${favourite.id}`));

      await user.click(within(card()!).getByRole('button', { name: /close/i }));
      expect(card()).not.toBeInTheDocument();
      expect(stubMapProps.last).toMatchObject({ carParks: [listed.id], chosenCarPark: null });
      await waitFor(() => expect(router.state.location.search).not.toContain('facility='));
    });

    it('takes the keyboard to the card, and back to the button of the favourites', async () => {
      const { user } = await pick();

      expect(card()).toHaveFocus();
      await user.keyboard('{Escape}');

      expect(card()).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'stub-favourites' })).toHaveFocus();
    });

    it('leaves the focus alone when it is picked with the mouse', async () => {
      await pick({ by: 'mouse' });

      expect(card()).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'stub-favourites' })).toHaveFocus();
    });

    it('shows a recommended one once its own answer is there', async () => {
      assistantPicks.candidate = {
        id: 'cand-saved',
        channel: 'MUNICIPAL_FACILITY',
        refId: favourite.id,
        title: 'Favourite Lot',
        latitude: favourite.latitude,
        longitude: favourite.longitude,
        distanceMeters: 900,
        baselineOrder: 0,
        reasons: [],
      };
      server.use(
        http.get(`${API_BASE}/parking/recommendations`, () => HttpResponse.json({}, { status: 503 })),
        http.post(`${API_BASE}/parking/recommendations`, () => HttpResponse.json({}, { status: 503 })),
      );
      renderWithProviders(<MapPage municipalDiscoveryEnabled smartParkingAssistantEnabled />, {
        initialEntries: ['/map?destLat=38.42&destLng=27.14&destLabel=Konak&destSource=GEOCODING'],
      });

      await userEvent.setup().click(await screen.findByRole('button', { name: 'stub-recommended-place' }));

      await waitFor(() => expect(card()).toHaveTextContent('Favourite Lot'));
      expect(asked).toBe(1);
    });

    it('has the card again after a reload', async () => {
      const said = vi.spyOn(toast, 'showInfo');
      const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, { initialEntries: [ADDRESS] });

      await waitFor(() => expect(card()).toHaveTextContent('Favourite Lot'));
      expect(stubMapProps.last).toMatchObject({ carParks: [favourite.id], chosenCarPark: favourite.id });
      expect(router.state.location.search).toContain(`facility=${favourite.id}`);
      expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();
      expect(said).not.toHaveBeenCalledWith(ABOUT_IT);
    });

    it('has it again after a reload with filters that leave it out of the list', async () => {
      const live = makeMunicipalFacility({
        ...listed,
        displayName: 'Live Lot',
        latitude: 38.461,
        availableSpaces: 12,
        availabilityFreshness: 'LIVE',
        availabilityObservationTimestamp: new Date().toISOString(),
      });
      const east = { ...live, id: '0b8f6c3a-0000-4000-8000-0000000000f5', latitude: favourite.latitude, longitude: 27.201 };
      server.use(
        http.get(`${API_BASE}/parking/facilities/nearby`, () =>
          HttpResponse.json([favourite, live, east], { headers: { 'X-Parkio-Roadside-Published': 'false' } }),
        ),
      );
      renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
        initialEntries: [`${ADDRESS}&municipalAvailability=available`],
      });

      await waitFor(() => expect(screen.getAllByText('Live Lot').length).toBeGreaterThan(0));
      expect(card()).toHaveTextContent('Favourite Lot');
      expect(stubMapProps.last).toMatchObject({
        carParks: [live.id, east.id, favourite.id],
        chosenCarPark: favourite.id,
        chosenReadAt: Date.now(),
      });
      // The list has it, so nothing more is asked for.
      expect(asked).toBe(0);
    });

    it('leaves another one at the same place on the map when the list has both', async () => {
      server.use(
        http.get(`${API_BASE}/parking/facilities/nearby`, () =>
          HttpResponse.json([favourite, listed], { headers: { 'X-Parkio-Roadside-Published': 'false' } }),
        ),
      );
      renderWithProviders(<MapPage municipalDiscoveryEnabled />, { initialEntries: [ADDRESS] });

      await waitFor(() => expect(card()).toHaveTextContent('Favourite Lot'));
      expect(stubMapProps.last).toMatchObject({
        carParks: [favourite.id, listed.id],
        chosenCarPark: favourite.id,
        chosenReadAt: Date.now(),
      });
    });

    it('asks for none by itself that was chosen by its marker', async () => {
      const { queryClient } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
        initialEntries: ['/map?lat=38.42&lng=27.14'],
      });
      const user = userEvent.setup();
      expect(await screen.findByText('Nearby Lot')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'stub-select-first-facility' }));
      expect(card()).toHaveTextContent('Nearby Lot');
      expect(stubMapProps.last).toMatchObject({ chosenCarPark: nearbyLot.id, chosenReadAt: Date.now() });

      await user.click(screen.getByRole('button', { name: 'stub-pick-center' }));

      await waitFor(() => expect(stubMapProps.last).toMatchObject({ carParks: [listed.id], chosenCarPark: null }));
      expect(card()).not.toBeInTheDocument();
      expect(queryClient.getQueryState(parkingKeys.municipalFacility(nearbyLot.id))).toBeUndefined();
    });

    it.each([
      ['the server has no such place', favourite.id],
      ['the id is none', 'konak-otoparki'],
    ])('says after a reload that it is no longer listed, and takes it out of the address, when %s', async (_case, id) => {
      const said = vi.spyOn(toast, 'showInfo');
      details = () => refused(404);
      const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
        initialEntries: [`/map?lat=38.46&lng=27.2&facility=${id}`],
      });

      await waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith(GONE));
      expect(card()).not.toBeInTheDocument();
      expect(stubMapProps.last).toMatchObject({ carParks: [listed.id], chosenCarPark: null });
      await waitFor(() => expect(router.state.location.search).toBe('?lat=38.46&lng=27.2'));
      expect(screen.getByRole('button', { name: /Search results, half/ })).toBeInTheDocument();

      const takenBack = vi.spyOn(toast, 'dismissInfo');
      await userEvent.setup().click(screen.getByRole('button', { name: 'stub-select-first-facility' }));
      expect(card()).toBeInTheDocument();
      expect(takenBack).toHaveBeenCalledWith(GONE);
    });

    it.each([
      ['the server fails', () => refused(503)],
      ['the connection breaks', () => HttpResponse.error()],
    ])('stays in the address for the next reload when %s, until another place is chosen', async (_case, answer) => {
      const said = vi.spyOn(toast, 'showInfo');
      details = answer;
      const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, { initialEntries: [ADDRESS] });
      const addresses: string[] = [];
      router.subscribe(({ location }) => addresses.push(location.search));

      await waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith(UNREAD));
      expect(card()).not.toBeInTheDocument();
      expect(stubMapProps.last).toMatchObject({ carParks: [listed.id], chosenCarPark: null });
      expect(screen.getByRole('button', { name: /Search results, half/ })).toBeInTheDocument();

      const user = userEvent.setup();
      const takenBack = vi.spyOn(toast, 'dismissInfo');
      await user.click(screen.getByRole('button', { name: 'stub-select-first-facility' }));
      await waitFor(() => expect(router.state.location.search).toContain(`facility=${listed.id}`));
      expect(addresses.filter((address) => !address.includes('facility='))).toEqual([]);
      // It would speak of the one whose card is open now.
      expect(takenBack).toHaveBeenCalledWith(UNREAD);

      await user.click(within(card()!).getByRole('button', { name: /close/i }));
      await waitFor(() => expect(router.state.location.search).toBe('?lat=38.46&lng=27.2'));
      expect(said).toHaveBeenCalledOnce();
    });

    it('leaves the address with the next search, so that no reload speaks of it again', async () => {
      const said = vi.spyOn(toast, 'showInfo');
      details = () => refused(503);
      const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, { initialEntries: [ADDRESS] });
      await waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith(UNREAD));
      expect(router.state.location.search).toContain(`facility=${favourite.id}`);

      await userEvent.setup().click(screen.getByRole('button', { name: 'stub-pick-center' }));

      await waitFor(() => expect(router.state.location.search).toContain('lat=41.5'));
      expect(router.state.location.search).not.toContain('facility=');
    });

    it('leaves the address when the next request learns that there is no such place', async () => {
      const said = vi.spyOn(toast, 'showInfo');
      details = () => refused(503);
      assistantPicks.favouriteFacilityId = favourite.id;
      const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled smartParkingAssistantEnabled />, {
        initialEntries: [ADDRESS],
      });
      await waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith(UNREAD));

      details = () => refused(404);
      await userEvent.setup().click(screen.getByRole('button', { name: 'stub-favourite-parking' }));

      await waitFor(() => expect(said).toHaveBeenLastCalledWith(GONE));
      await waitFor(() => expect(router.state.location.search).not.toContain('facility='));
    });

    it.each([
      [404, 'Seçtiğiniz yer artık listede yok. Başka bir yer seçebilirsiniz.'],
      [503, 'Seçtiğiniz yer şu anda gösterilemiyor. Listeden başka bir yer seçebilirsiniz.'],
    ])('says it in Turkish too (%s)', async (status, sentence) => {
      await withLocale('tr');
      const said = vi.spyOn(toast, 'showInfo');
      details = () => refused(status);
      renderWithProviders(<MapPage municipalDiscoveryEnabled />, { initialEntries: [ADDRESS] });

      await waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith(sentence));
    });

    it('goes with a word once the server has it no longer', async () => {
      const said = vi.spyOn(toast, 'showInfo');
      const { queryClient, router } = await pick();
      expect(card()).toBeInTheDocument();

      details = () => refused(404);
      await act(() => queryClient.refetchQueries({ queryKey: parkingKeys.municipalFacility(favourite.id) }));

      await waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith(GONE));
      expect(card()).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Search results, half/ })).toBeInTheDocument();
      await waitFor(() => expect(router.state.location.search).not.toContain('facility='));
    });

    it('stays, as old as its own numbers are, when it cannot be read again', async () => {
      const said = vi.spyOn(toast, 'showInfo');
      details = () => refused(503);
      // Read as live, long enough ago for the number to be out of date by now.
      const readAt = Date.now() - 16 * 60_000;
      const observedAt = new Date(readAt - 4 * 60_000).toISOString();
      const record: MunicipalFacility = {
        ...favourite,
        availableSpaces: 12,
        freshness: 'LIVE',
        availabilityFreshness: 'LIVE',
        availabilityObservationTimestamp: observedAt,
      };
      const { queryClient } = await pick({ record, readAt });
      await act(() => queryClient.refetchQueries({ queryKey: parkingKeys.municipalFacility(favourite.id) }));
      expect(asked).toBeGreaterThan(0);

      expect(card()).toHaveTextContent('Live data temporarily out of date · 20m ago');
      expect(stubMapProps.last).toMatchObject({ chosenCarPark: favourite.id, chosenReadAt: readAt });
      expect(said).not.toHaveBeenCalledWith(ABOUT_IT);
    });

    it('is left behind without a word by a search somewhere else', async () => {
      const said = vi.spyOn(toast, 'showInfo');
      const { router, user } = await pick();
      expect(card()).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'stub-pick-center' }));

      await waitFor(() => expect(router.state.location.search).not.toContain('facility='));
      expect(card()).not.toBeInTheDocument();
      expect(said).not.toHaveBeenCalledWith(ABOUT_IT);
    });
  });

  describe('found by its name in the search field', () => {
    const card = () => screen.queryByTestId('selected-municipal-facility-preview');
    const field = () => screen.getByLabelText('Search location');
    const carPark = geocodeResult({
      id: `car-park:${favourite.id}`,
      primary: 'Favourite Lot',
      displayName: 'Favourite Lot, Karşıyaka, İzmir',
      kind: 'CAR_PARK',
      facilityId: favourite.id,
      lat: favourite.latitude,
      lng: favourite.longitude,
    });

    /** Chooses `found` by its name. `release` lets the answers about that place come. */
    async function choose({
      found = carPark,
      listed = true,
      held = false,
      byKey = false,
      radius = '',
      address = '/map?lat=38.42&lng=27.14',
    } = {}) {
      let release: () => void = () => undefined;
      const released = held ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve();
      server.use(
        http.get(GEOCODING_URL, () => HttpResponse.json({ results: [found] })),
        http.get(`${API_BASE}/parking/facilities/nearby`, async ({ request }) => {
          const there = Number(new URL(request.url).searchParams.get('lat')) > 38.45;
          if (there) await released;
          return HttpResponse.json(there ? (listed ? [favourite] : []) : [nearbyLot], {
            headers: { 'X-Parkio-Roadside-Published': 'false' },
          });
        }),
        http.get(`${API_BASE}/parking/facilities/${favourite.id}`, async () => {
          await released;
          return HttpResponse.json(favourite);
        }),
      );
      const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, { initialEntries: [address] });
      await waitFor(() => expect(screen.getByTestId('map-center')).toHaveTextContent('38.42,27.14'));
      const user = userEvent.setup();
      if (radius) {
        await openSearchOptions(user);
        await user.type(screen.getByLabelText('Search radius (metres)'), radius);
        await user.click(screen.getByRole('button', { name: 'Close' }));
      }
      await user.type(field(), 'Favou');
      const option = await screen.findByRole('option', { name: /Favourite Lot|Konak Pier/ });
      await (byKey ? user.keyboard('{ArrowDown}{Enter}') : user.click(option));
      return { router, user, release };
    }

    it.each([
      ['which the list holds', true],
      ['which the list leaves out', false],
    ])('opens its card and takes the focus there, %s', async (_case, listed) => {
      const { router } = await choose({ listed });

      await waitFor(() => expect(card()).toHaveFocus());
      expect(card()).toHaveTextContent('Favourite Lot');
      expect(screen.getByTestId('map-center')).toHaveTextContent('38.46,27.2');
      expect(stubMapProps.last).toMatchObject({ chosenCarPark: favourite.id });
      await waitFor(() => expect(router.state.location.search).toContain(`facility=${favourite.id}`));
    });

    // The field opens the keyboard of a phone.
    it.each([
      ['the field when a key in it chose the car park', true, field],
      [
        'the results when a press on the suggestion did',
        false,
        () => within(screen.getByRole('region', { name: 'Search results' })).getAllByRole('button')[0],
      ],
    ])('goes back with Escape to %s', async (_case, byKey, place) => {
      const { user } = await choose({ byKey });
      await waitFor(() => expect(card()).toHaveFocus());

      await user.keyboard('{Escape}');

      expect(card()).not.toBeInTheDocument();
      expect(place()).toHaveFocus();
    });

    it('shows the car parks again that were switched off', async () => {
      const { router } = await choose({ address: '/map?lat=38.42&lng=27.14&municipalLayer=0' });

      expect(await screen.findByTestId('selected-municipal-facility-preview')).toHaveTextContent('Favourite Lot');
      expect(router.state.location.search).not.toContain('municipalLayer=0');
    });

    it.each([
      ['types on', (user: ReturnType<typeof userEvent.setup>) => user.type(field(), ' 2')],
      ['goes on to the next control', (user: ReturnType<typeof userEvent.setup>) => user.tab()],
    ])('leaves the focus to somebody who %s before the card is there', async (_case, goOn) => {
      const { user, release } = await choose({ held: true });
      expect(card()).not.toBeInTheDocument();
      await goOn(user);
      const at = document.activeElement;

      release();

      expect(await screen.findByTestId('selected-municipal-facility-preview')).toBeInTheDocument();
      expect(at).not.toBe(document.body);
      expect(at).toHaveFocus();
    });

    it('opens nothing while the search around it waits for a radius that can be read', async () => {
      // The present list holds this one, so its card needs no search to come. One further away would not show it.
      const inList = { ...carPark, facilityId: nearbyLot.id, lat: nearbyLot.latitude, lng: nearbyLot.longitude };
      const { router } = await choose({ found: inList, radius: '50.000' });

      expect(await screen.findByText(/type the radius in metres without separators/)).toBeInTheDocument();
      // Long enough for a card to come.
      await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
      expect(card()).not.toBeInTheDocument();
      expect(router.state.location.search).not.toContain('facility=');
    });

    it('opens nothing for a place that is no car park', async () => {
      const { router } = await choose({ found: geocodeResult({ lat: 38.46, lng: 27.2 }) });

      await waitFor(() => expect(router.state.location.search).toContain('lat=38.46'));
      await waitFor(() => expect(screen.getAllByText('Favourite Lot').length).toBeGreaterThan(0));
      expect(card()).not.toBeInTheDocument();
      expect(field()).toHaveFocus();
    });
  });
});

describe('MapPage without a position on mount (E2E-WB-36)', () => {
  const searched: string[] = [];
  const aroundTheCentre = 'parking around the Izmir city centre is shown';
  const pendingNotice = `Your location is taking a while, so ${aroundTheCentre} for now. You can search elsewhere.`;

  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    searched.length = 0;
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' }),
      ),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json(parkingSessionLifecycleConfig),
      ),
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        const query = new URL(request.url).searchParams;
        searched.push(`${query.get('lat')},${query.get('lng')}`);
        return HttpResponse.json([spot]);
      }),
    );
    // Real time still flows, so msw and user-event settle; the test moves the page's own timers on.
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(TEST_NOW);
  });

  afterEach(async () => {
    await clearUserSessionQueries(runtime.queryClient);
    resetAuth(runtime);
    restoreGeolocation();
  });

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  /** A browser whose position request answers only when the test says so (a prompt left open, a slow fix). */
  function stubLateGeolocation() {
    const answer: { fix: (lat: number, lng: number) => void; deny: () => void } = {
      fix: () => undefined,
      deny: () => undefined,
    };
    stubGeolocation({
      getCurrentPosition: (success, error) => {
        answer.fix = (latitude, longitude) =>
          success({ coords: { latitude, longitude, accuracy: 10 } } as GeolocationPosition);
        answer.deny = () =>
          error?.({ code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError);
      },
    });
    return answer;
  }

  /** Spots only around the user's position (41.51,29.51), as when a shared spot is far from the centre. */
  function serveSpotOnlyNearTheUser() {
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
        const query = new URL(request.url).searchParams;
        searched.push(`${query.get('lat')},${query.get('lng')}`);
        return HttpResponse.json(query.get('lat') === '41.51' ? [spot] : []);
      }),
    );
  }

  it('keeps the phone sheet down when it searches around the default centre on its own', async () => {
    stubGeolocation({
      getCurrentPosition: (_success, error) =>
        error?.({ code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError),
    });
    renderWithProviders(<MapPage />);

    expect(await screen.findByText(`Location permission was not granted, so ${aroundTheCentre}. You can search elsewhere.`)).toBeInTheDocument();
    await waitFor(() => expect(searched).toEqual(['38.4237,27.1428']));
    await waitFor(() => expect(screen.getByTestId('stub-spot-count')).toHaveTextContent('1'));
    // The map stays in view under the notice; the results wait in the collapsed sheet.
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();
  });

  it('searches around the default centre after a bounded wait while the position prompt stays unanswered', async () => {
    stubLateGeolocation();
    renderWithProviders(<MapPage />);
    await screen.findByTestId('map-center');

    await advance(2_900);
    expect(searched).toEqual([]);

    await advance(200);
    await waitFor(() => expect(searched).toEqual(['38.4237,27.1428']));
    expect(await screen.findByText(pendingNotice)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();

    // One wait only: nothing repeats (the list's own refresh comes at 30 s).
    await advance(20_000);
    expect(searched).toEqual(['38.4237,27.1428']);
  });

  it('moves to a position that comes after that search while the user has not moved the map or searched', async () => {
    const answer = stubLateGeolocation();
    renderWithProviders(<MapPage />);
    await screen.findByTestId('map-center');
    await advance(3_000);
    await waitFor(() => expect(searched).toEqual(['38.4237,27.1428']));

    act(() => answer.fix(41.1, 29.1));

    await waitFor(() => expect(searched).toEqual(['38.4237,27.1428', '41.1,29.1']));
    expect(screen.getByTestId('map-center')).toHaveTextContent('41.1,29.1');
    expect(screen.queryByText(pendingNotice)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();
  });

  it('waits for a late position, and keeps the spot the URL names, instead of searching the default centre (B2 of #1012)', async () => {
    serveSpotOnlyNearTheUser();
    const answer = stubLateGeolocation();
    const { router } = renderWithProviders(<MapPage />, { initialEntries: [`/map?spot=${spot.id}`] });
    await screen.findByTestId('map-center');

    await advance(3_500);
    expect(searched).toEqual([]);
    expect(router.state.location.search).toBe(`?spot=${spot.id}`);
    expect(screen.queryByText(pendingNotice)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();

    act(() => answer.fix(41.51, 29.51));

    await waitFor(() => expect(searched).toEqual(['41.51,29.51']));
    expect(await screen.findByTestId('selected-spot-preview')).toBeInTheDocument();
    expect(router.state.location.search).toBe(`?spot=${spot.id}`);
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();
  });

  it('keeps the spot the URL names through the wait when the position is refused after it (B2 of #1012)', async () => {
    serveSpotOnlyNearTheUser();
    const answer = stubLateGeolocation();
    const { router } = renderWithProviders(<MapPage />, { initialEntries: [`/map?spot=${spot.id}`] });
    await screen.findByTestId('map-center');

    await advance(3_500);
    expect(searched).toEqual([]);
    expect(router.state.location.search).toBe(`?spot=${spot.id}`);
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toBeInTheDocument();

    // The refusal then ends it as one on mount does (see "gives up %s the URL named ..."): the default
    // centre is searched quietly, its answer does not hold the spot, and the sheet that waited for the
    // spot's preview opens.
    act(() => answer.deny());

    expect(await screen.findByText(`Location permission was not granted, so ${aroundTheCentre}. You can search elsewhere.`)).toBeInTheDocument();
    await waitFor(() => expect(searched).toEqual(['38.4237,27.1428']));
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(screen.getByRole('button', { name: /Search results, half/ })).toBeInTheDocument();
  });

  it('leaves the map and the selection where they are when a late position comes after the user selected a spot', async () => {
    const answer = stubLateGeolocation();
    renderWithProviders(<MapPage />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await screen.findByTestId('map-center');
    await advance(3_000);
    await waitFor(() => expect(searched).toEqual(['38.4237,27.1428']));
    await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
    expect(screen.getByTestId('selected-spot-preview')).toBeInTheDocument();

    act(() => answer.fix(41.1, 29.1));
    await advance(500);

    expect(searched).toEqual(['38.4237,27.1428']);
    expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
    expect(screen.getByTestId('selected-spot-preview')).toBeInTheDocument();
  });

  it('leaves the map where it is when a late position comes after the user took it to the parked car', async () => {
    server.use(
      http.get(`${API_BASE}/parking/sessions/active`, () => HttpResponse.json(activeParkingSession)),
    );
    const answer = stubLateGeolocation();
    renderWithProviders(<MapPage />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await screen.findByTestId('active-parking-session-card');
    await advance(3_000);
    await waitFor(() => expect(searched).toEqual(['38.4237,27.1428']));
    await user.click(screen.getByRole('button', { name: 'stub-recenter-parked-car' }));
    expect(screen.getByTestId('stub-parked-car')).toHaveAttribute('data-selected', 'true');

    act(() => answer.fix(41.1, 29.1));
    await advance(500);

    expect(searched).toEqual(['38.4237,27.1428']);
    expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
  });

  it('keeps the locate controls off while the first position is still on its way after the wait', async () => {
    stubLateGeolocation();
    renderWithProviders(<MapPage />);
    await screen.findByTestId('map-center');
    await advance(3_000);
    await waitFor(() => expect(searched).toEqual(['38.4237,27.1428']));

    // The page's own request is still running: locating again cannot start a second one, or move the map.
    const ask = vi.spyOn(navigator.geolocation, 'getCurrentPosition');
    const locateControls = screen.getAllByRole('button', { name: /Use my location|Locating/ });
    expect(locateControls.length).toBeGreaterThan(0);
    for (const control of locateControls) {
      expect(control).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(control);
    }
    expect(ask).not.toHaveBeenCalled();
  });

  it.each([
    ['searched elsewhere', 'stub-pick-center', ['38.4237,27.1428', '41.5,29.5']],
    ['moved the map', 'stub-pan-to-ankara', ['38.4237,27.1428']],
  ])('leaves the map where it is when a late position comes after the user %s', async (_what, control, expected) => {
    const answer = stubLateGeolocation();
    renderWithProviders(<MapPage />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await screen.findByTestId('map-center');
    await advance(3_000);
    await waitFor(() => expect(searched).toEqual(['38.4237,27.1428']));
    await user.click(screen.getByRole('button', { name: control }));
    await waitFor(() => expect(searched).toEqual(expected));
    const centre = screen.getByTestId('map-center').textContent;

    act(() => answer.fix(41.1, 29.1));
    await advance(500);

    expect(searched).toEqual(expected);
    expect(screen.getByTestId('map-center')).toHaveTextContent(centre ?? '');
  });

  it('takes the notice about the wait away with a search elsewhere, and keeps the locate controls off (WM-1)', async () => {
    stubLateGeolocation();
    renderWithProviders(<MapPage />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await screen.findByTestId('map-center');
    await advance(3_000);
    expect(await screen.findByText(pendingNotice)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'stub-pick-center' }));

    await waitFor(() => expect(screen.queryByText(pendingNotice)).not.toBeInTheDocument());
    // The page's own request is still on its way.
    for (const control of screen.getAllByRole('button', { name: /Use my location|Locating/ })) {
      expect(control).toHaveAttribute('aria-disabled', 'true');
    }
  });

  it('clears its one wait when the page is gone before it ends, and searches nothing', async () => {
    stubLateGeolocation();
    const setTimer = vi.spyOn(globalThis, 'setTimeout');
    const clearTimer = vi.spyOn(globalThis, 'clearTimeout');
    const { unmount } = renderWithProviders(<MapPage />);
    await screen.findByTestId('map-center');
    const waits = setTimer.mock.calls.flatMap(([, delay], index) =>
      delay === 3_000 ? [setTimer.mock.results[index].value] : [],
    );
    expect(waits).toHaveLength(1);

    unmount();
    expect(clearTimer).toHaveBeenCalledWith(waits[0]);
    await advance(10_000);

    expect(searched).toEqual([]);
  });
});

describe('MapPage panels, order and keyboard', () => {
  let screenSize: ReturnType<typeof stubWindowSize> | null = null;

  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    stubGeolocation(UNANSWERED_GEOLOCATION);
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/users/me/vehicle`, () => HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' })),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([spot])),
      http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([facility])),
    );
  });
  afterEach(() => {
    screenSize?.restore();
    screenSize = null;
    stubMapProps.tileNotice = false;
    restoreGeolocation();
    resetAuth(runtime);
  });

  const facility = makeMunicipalFacility({ id: 'fac-1', displayName: 'Municipal Lot', latitude: 41.5, longitude: 29.5 });
  const AT_A_PLACE = { initialEntries: ['/map?lat=41.5&lng=29.5'] };
  const renderAt = (width: number, height: number) => {
    screenSize = stubWindowSize(width, height);
    return renderWithProviders(<MapPage municipalDiscoveryEnabled />, AT_A_PLACE);
  };
  const results = () => screen.findByRole('region', { name: 'Search results' });
  const follows = (first: Element, second: Element) =>
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

  it.each([
    ['a phone', 390, 844, true],
    ['a phone held sideways', 844, 390, true],
    ['a tablet held upright', 768, 1024, true],
    ['a small laptop', 1024, 768, false],
  ])('shows the results on %s in a sheet or in the sidebar', async (_, width, height, sheet) => {
    renderAt(width, height);

    // The sheet has its position; the sidebar has none.
    if (sheet) expect(await results()).toHaveAttribute('data-state');
    else expect(await results()).not.toHaveAttribute('data-state');
    expect(stubMapProps.last).toMatchObject({ centerInUncovered: sheet });
  });

  it.each([
    ['phone', 390, 844],
    ['desktop', 1280, 800],
  ])('puts the search and the results before the map in the tab order: %s', async (_, width, height) => {
    renderAt(width, height);
    await screen.findByText('Stub Address 7');

    const search = screen.getAllByRole('combobox')[0];
    const list = await results();
    const map = screen.getByRole('button', { name: 'stub-pick-center' });
    expect(follows(search, list)).toBe(true);
    expect(follows(list, map)).toBe(true);
  });

  it.each([
    ['a phone, on the grip of the sheet', 390, 844, ['Community spots: 1 · Municipal facilities: 1']],
    ['a desktop, in each list', 1280, 800, ['1 spot', '1 municipal facility shown']],
  ])('tells the numbers of an answer once on %s (AY-5)', async (_, width, height, said) => {
    renderAt(width, height);
    await screen.findByText('Municipal Lot');
    await screen.findByText('Stub Address 7');

    const spoken = () =>
      [...document.querySelectorAll('[role="status"], [aria-live="polite"]')]
        .map((region) => region.textContent)
        .filter((text) => /\d/.test(text ?? ''));
    await waitFor(() => expect(spoken()).toEqual(said));
  });

  it('begins the name of the grip of the sheet with the words that stand on it (AY-9)', async () => {
    renderAt(390, 844);
    await screen.findByText('Municipal Lot');
    await expectSettledMapSheetSummary('Community spots: 1 · Municipal facilities: 1');

    expect(screen.getByRole('button', { name: /Search results, / })).toHaveAccessibleName(
      'Community spots: 1 · Municipal facilities: 1. Search results, half open. Drag or use arrow keys to resize.',
    );
  });

  describe('a search that finds nothing (PG-7)', () => {
    const IN_ANKARA = { initialEntries: ['/map?lat=39.9334&lng=32.8597'] };

    it('searches 5 km around the same place at one press, and the keyboard stays in the results', async () => {
      const radii: (string | null)[] = [];
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) => {
          const query = new URL(request.url).searchParams;
          radii.push(query.get('radius'));
          return HttpResponse.json(query.get('radius') === '5000' ? [spot] : []);
        }),
        http.get(`${API_BASE}/parking/facilities/nearby`, () => HttpResponse.json([])),
      );
      renderAt(1280, 800);
      const user = userEvent.setup();
      const list = await results();
      const wider = await within(list).findByRole('button', { name: 'Search wider (5 km)' });
      expect(within(list).getByRole('link', { name: 'Share a spot' })).toHaveAttribute('href', '/upload');

      wider.focus();
      await user.keyboard('{Enter}');

      expect(await within(list).findByText('Stub Address 7')).toBeInTheDocument();
      expect(radii).toEqual([null, '5000']);
      expect(list).toContainElement(document.activeElement as HTMLElement);
      expect(screen.queryByRole('button', { name: /Search wider/ })).not.toBeInTheDocument();
    });

    it('offers no wider search where the search is as wide already', async () => {
      server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
      renderWithProviders(<MapPage municipalDiscoveryEnabled />, {
        initialEntries: ['/map?lat=41.5&lng=29.5&radius=5000'],
      });
      expect(await screen.findByRole('link', { name: 'Share a spot' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Search wider/ })).not.toBeInTheDocument();
    });

    it('leads from a city without car park data to İzmir', async () => {
      const centres: (string | null)[] = [];
      server.use(
        http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])),
        http.get(`${API_BASE}/parking/facilities/nearby`, ({ request }) => {
          const lat = new URL(request.url).searchParams.get('lat');
          centres.push(lat);
          return HttpResponse.json(lat === '38.4237' ? [facility] : []);
        }),
      );
      screenSize = stubWindowSize(1280, 800);
      const { router } = renderWithProviders(<MapPage municipalDiscoveryEnabled />, IN_ANKARA);
      const user = userEvent.setup();
      const show = await screen.findByRole('button', { name: 'Show Izmir' });
      const recentred = Number(screen.getByTestId('stub-recenter-request').textContent);

      show.focus();
      await user.keyboard('{Enter}');

      expect(await screen.findByText('Municipal Lot')).toBeInTheDocument();
      expect(centres).toEqual(['39.9334', '38.4237']);
      expect(screen.getByText('Searching near the Izmir city centre')).toBeInTheDocument();
      expect(screen.getByTestId('map-center')).toHaveTextContent('38.4237,27.1428');
      expect(stubMapProps.last.zoom).toBe(12);
      expect(Number(screen.getByTestId('stub-recenter-request').textContent)).toBeGreaterThan(recentred);
      expect(router.state.location.search).not.toContain('39.93');
      expect(document.activeElement).not.toBe(document.body);
    });
  });

  it("lists the drivers' own spots before the municipal car parks", async () => {
    renderAt(390, 844);

    expect(follows(await screen.findByText('Stub Address 7'), await screen.findByText('Municipal Lot'))).toBe(true);
  });

  it('orders the lists anew when closing the Smart Return notice narrows the search', async () => {
    server.use(
      http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturnSettings)),
      http.get(`${API_BASE}/users/me/preferences`, () =>
        HttpResponse.json({ preferredRadiusMeters: 2500, notificationsEnabled: true, preferredLocale: 'en' }),
      ),
      http.get(`${API_BASE}/parking/spots/nearby`, ({ request }) =>
        HttpResponse.json(new URL(request.url).searchParams.has('radius') ? [spot] : []),
      ),
    );
    screenSize = stubWindowSize(390, 844);
    renderWithProviders(<MapPage municipalDiscoveryEnabled />, { initialEntries: ['/map?smartReturn=1'] });
    expect(follows(await screen.findByText('Stub Address 7'), await screen.findByText('Municipal Lot'))).toBe(true);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Dismiss Smart Return notice' }));

    const nothing = await screen.findByText(/Municipal facilities above/);
    expect(follows(await screen.findByText('Municipal Lot'), nothing)).toBe(true);
  });

  it('lists the municipal car parks first where the drivers have shared nothing', async () => {
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
    renderAt(390, 844);

    const municipal = await screen.findByText('Municipal Lot');
    // The words that point up to that list.
    expect(follows(municipal, await screen.findByText(/Municipal facilities above/))).toBe(true);
  });

  it('keeps the order of the lists when a later answer to the same search is empty', async () => {
    let answer: PublicSpot[] = [spot];
    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json(answer)));
    const { queryClient } = renderAt(390, 844);
    await screen.findByText('Stub Address 7');
    const municipal = await screen.findByText('Municipal Lot');

    answer = [];
    await act(() => queryClient.invalidateQueries());

    const empty = await screen.findByText(/No spots found in this area/);
    expect(follows(empty, municipal)).toBe(true);
  });

  it('shows no list below one that may still come above it, unless that one fails', async () => {
    let fail = false;
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, async () => {
        if (!fail) await delay('infinite');
        return HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Unavailable'), { status: 503 });
      }),
    );
    const waiting = renderAt(390, 844);
    await waitFor(() => expect(screen.getByTestId('stub-municipal-count')).toHaveTextContent('1'));
    expect(screen.queryByText('Municipal Lot')).not.toBeInTheDocument();
    // Not for long, though: a slow answer about the one list does not hide the other.
    expect(await screen.findByText('Municipal Lot', undefined, { timeout: 3_000 })).toBeInTheDocument();
    waiting.unmount();

    fail = true;
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    renderWithProviders(<MapPage municipalDiscoveryEnabled />, AT_A_PLACE);
    expect(await screen.findByText('Municipal Lot')).toBeInTheDocument();
  });

  it('keeps the municipal list while a failed spot search is asked again', async () => {
    let asked = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/nearby`, async () => {
        asked += 1;
        if (asked > 1) await delay('infinite');
        return HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Unavailable'), { status: 503 });
      }),
    );
    renderAt(390, 844);
    const row = await screen.findByText('Municipal Lot');

    act(() => void runtime.queryClient.refetchQueries({ queryKey: parkingKeys.all }));
    await waitFor(() => expect(asked).toBe(2));

    expect(row).toBeInTheDocument();
  });

  it.each([
    ['closes the search options over the map when the keyboard reaches a marker', 'stub-select-first-spot', 'false'],
    ["leaves them open on the map's notice above them", 'stub-tile-retry', 'true'],
  ])('%s', async (_, control, open) => {
    stubMapProps.tileNotice = true;
    renderAt(720, 450);
    const options = await screen.findByRole('button', { name: 'Search options' });
    await userEvent.setup().click(options);
    expect(options).toHaveAttribute('aria-expanded', 'true');

    const target = await screen.findByRole('button', { name: control });
    act(() => target.focus());

    expect(options).toHaveAttribute('aria-expanded', open);
  });

  it("shows the map's notice in the search panel on a desktop, which would cover it on the map", async () => {
    stubMapProps.tileNotice = true;
    renderAt(1366, 768);

    const retry = await screen.findByRole('button', { name: 'stub-tile-retry' });
    const panel = retry.closest<HTMLElement>('.glass-panel')!;
    expect(panel).toContainElement(screen.getByRole('heading', { level: 1 }));
    // It comes and goes with the tiles: what a person searches with stays where it is.
    const locate = within(panel).getByRole('button', { name: 'Use my location' });
    expect(locate.compareDocumentPosition(retry)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('takes the keyboard from a marker to its card, and back when Escape closes it', async () => {
    renderAt(1280, 800);
    const user = userEvent.setup();
    const marker = await screen.findByRole('button', { name: 'stub-select-first-spot' });

    act(() => marker.focus());
    await user.keyboard('{Enter}');
    const card = await screen.findByTestId('selected-spot-preview');
    expect(card.contains(document.activeElement) || document.activeElement?.contains(card)).toBe(true);
    await user.tab();
    expect(card).toContainElement(document.activeElement as HTMLElement);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('selected-spot-preview')).not.toBeInTheDocument());
    expect(marker).toHaveFocus();
  });

  it('goes back to the results of a collapsed sheet when the card chosen from its list closes', async () => {
    renderAt(390, 844);
    const user = userEvent.setup();
    const showOnMap = await screen.findByRole('button', { name: /show .*on (the )?map/i });

    act(() => showOnMap.focus());
    await user.keyboard('{Enter}');
    const card = await screen.findByTestId('selected-spot-preview');
    const close = within(card).getByRole('button', { name: /close/i });
    act(() => close.focus());
    await user.keyboard('{Enter}');

    await waitFor(() => expect(screen.queryByTestId('selected-spot-preview')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Search results, collapsed/ })).toHaveFocus();
  });

  it.each([
    ['the results of a desktop', 1280, 800],
    ['the grip of the sheet on a phone', 390, 844],
  ])('goes to %s when the spot is taken and its card goes by itself', async (_, width, height) => {
    const { queryClient } = renderAt(width, height);
    const user = userEvent.setup();
    const marker = await screen.findByRole('button', { name: 'stub-select-first-spot' });
    act(() => marker.focus());
    // A card that a press has closed before says nothing of this one.
    await user.keyboard('{Enter}');
    await screen.findByTestId('selected-spot-preview');
    await user.keyboard('{Escape}');
    expect(marker).toHaveFocus();
    await user.keyboard('{Enter}');
    const card = await screen.findByTestId('selected-spot-preview');
    await user.tab();
    expect(card).toContainElement(document.activeElement as HTMLElement);

    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
    await act(() => queryClient.refetchQueries({ type: 'active' }));

    await waitFor(() => expect(card).not.toBeInTheDocument());
    const [first] = within(await results()).getAllByRole('button');
    expect(first).toHaveFocus();
  });

  it.each([
    ['in the search field', () => screen.getAllByRole('combobox')[0]],
    ['nowhere', () => document.body],
  ])('leaves the focus %s when a card goes by itself behind it', async (_, place) => {
    const { queryClient } = renderAt(1280, 800);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
    const card = await screen.findByTestId('selected-spot-preview');
    act(() => (document.activeElement as HTMLElement).blur());
    act(() => place().focus());
    expect(place()).toHaveFocus();

    server.use(http.get(`${API_BASE}/parking/spots/nearby`, () => HttpResponse.json([])));
    await act(() => queryClient.refetchQueries({ type: 'active' }));

    await waitFor(() => expect(card).not.toBeInTheDocument());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(place()).toHaveFocus();
  });

  it('moves no focus when the mouse closes the card', async () => {
    renderAt(1280, 800);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
    const card = await screen.findByTestId('selected-spot-preview');

    await user.click(within(card).getByRole('button', { name: /close/i }));

    await waitFor(() => expect(card).not.toBeInTheDocument());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.body).toHaveFocus();
  });

  it('leaves the focus alone when a marker is clicked', async () => {
    renderAt(1280, 800);
    const user = userEvent.setup();
    const marker = await screen.findByRole('button', { name: 'stub-select-first-spot' });

    await user.click(marker);

    expect(await screen.findByTestId('selected-spot-preview')).toBeInTheDocument();
    expect(marker).toHaveFocus();
  });

  it('keeps the card when Escape is pressed in the search field', async () => {
    renderAt(1280, 800);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'stub-select-first-spot' }));
    await screen.findByTestId('selected-spot-preview');

    await user.click(screen.getAllByRole('combobox')[0]);
    await user.keyboard('{Escape}');

    expect(screen.getByTestId('selected-spot-preview')).toBeInTheDocument();
  });
});
