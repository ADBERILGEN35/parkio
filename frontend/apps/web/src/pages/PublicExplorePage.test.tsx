import { SUPPORT_CONTACT_EMAIL } from '@parkio/types';
import { onlineManager } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DESKTOP_QUERY } from '@/lib/useMediaQuery';
import { API_BASE, server } from '@/test/server';
import {
  createTestAppRuntime,
  createTestQueryClient,
  renderWithProviders,
  withLocale,
} from '@/test/utils';
import { PublicExplorePage } from './PublicExplorePage';

vi.mock('@/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/env')>();
  return {
    ...actual,
    frontendConfig: {
      ...actual.frontendConfig,
      features: { ...actual.frontendConfig.features, publicExplore: true },
      registrationModeBootstrap: 'CLOSED',
    },
  };
});

// The props of each render of the stubbed map (Asana 1219147334320125: fan-out and coordinates).
const mapRenders = vi.hoisted(
  () =>
    [] as Array<{
      municipalFacilities: Array<{ id: string; latitude: number; longitude: number }>;
      fanOutMunicipalMarkers?: boolean;
      topOverlayRef?: { current: HTMLElement | null };
      recenterRequest?: number;
      frameRevision?: string;
      framePoints?: Array<{ lat: number; lng: number }>;
      frameEnabled?: boolean;
      frameMaxZoom?: number;
      showFloatingControls?: boolean;
      tileNoticeTarget?: HTMLElement | null;
      municipalFreshnessClock?: { nowMs: number; receivedAtMs: number };
      center: { lat: number; lng: number };
      zoom?: number;
    }>,
);

vi.mock('@/components/map/NearbySpotsMap', () => ({
  NearbySpotsMap: ({
    municipalFacilities,
    onSelectMunicipalFacility,
    onLocate,
    locating,
    spots,
    destinationMarker,
    onStyleUnavailable,
    fanOutMunicipalMarkers,
    topOverlayRef,
    onViewCenterChange,
    recenterRequest,
    discoveryFrame,
    showFloatingControls,
    onStyleRecovered,
    tileNoticeTarget,
    municipalFreshnessClock,
    center,
    zoom,
    selectionSummary,
  }: {
    selectionSummary?: string | null;
    showFloatingControls?: boolean;
    onStyleRecovered?: () => void;
    tileNoticeTarget?: HTMLElement | null;
    municipalFreshnessClock?: { nowMs: number; receivedAtMs: number };
    center: { lat: number; lng: number };
    zoom?: number;
    recenterRequest?: number;
    discoveryFrame?: {
      revision: string;
      points: Array<{ lat: number; lng: number }>;
      enabled: boolean;
      maxZoom?: number;
    };
    municipalFacilities: Array<{ id: string; displayName: string | null; latitude: number; longitude: number }>;
    onSelectMunicipalFacility?: (id: string | null) => void;
    onLocate?: () => void;
    locating?: boolean;
    spots: unknown[];
    destinationMarker?: { latitude: number; longitude: number; label: string } | null;
    onStyleUnavailable?: () => void;
    fanOutMunicipalMarkers?: boolean;
    topOverlayRef?: { current: HTMLElement | null };
    onViewCenterChange?: (
      center: { lat: number; lng: number },
      viewWidthMeters?: number,
      byUser?: boolean,
    ) => void;
  }) => {
    mapRenders.push({
      municipalFacilities,
      fanOutMunicipalMarkers,
      topOverlayRef,
      recenterRequest,
      frameRevision: discoveryFrame?.revision,
      framePoints: discoveryFrame?.points,
      frameEnabled: discoveryFrame?.enabled,
      frameMaxZoom: discoveryFrame?.maxZoom,
      showFloatingControls,
      tileNoticeTarget,
      municipalFreshnessClock,
      center,
      zoom,
    });
    return (
    <div aria-label="Parkio public parking map" data-testid="public-explore-map">
      {/* Stands in for MapLibre reporting a style that never loaded (CL-F20). */}
      <button type="button" data-testid="fail-map-style" onClick={() => onStyleUnavailable?.()}>
        Fail style
      </button>
      {/* Stands in for the style that loads after the map's own "load again" button. */}
      <button type="button" data-testid="recover-map-style" onClick={() => onStyleRecovered?.()}>
        Recover style
      </button>
      {/* Settled views of a map about 4 km wide: moved by the page, a nudge and a drag by the user. */}
      <button
        type="button"
        data-testid="page-moves-map"
        onClick={() => onViewCenterChange?.({ lat: 38.4437, lng: 27.1628 }, 4_000, false)}
      >
        Page moves the map
      </button>
      <button
        type="button"
        data-testid="user-nudges-map"
        onClick={() => onViewCenterChange?.({ lat: 38.4447, lng: 27.1638 }, 4_000, true)}
      >
        User nudges the map
      </button>
      <button
        type="button"
        data-testid="user-drags-map"
        onClick={() => onViewCenterChange?.({ lat: 38.4600004, lng: 27.2200004 }, 4_000, true)}
      >
        User drags the map
      </button>
      <button
        type="button"
        data-testid="user-drags-far"
        onClick={() => onViewCenterChange?.({ lat: 38.5, lng: 27.3 }, 4_000, true)}
      >
        User drags the map far
      </button>
      {/* Stands in for the user panning the map to Ankara: MapLibre reports the settled view. */}
      <button
        type="button"
        data-testid="pan-map-to-ankara"
        onClick={() => onViewCenterChange?.({ lat: 39.9208, lng: 32.8541 })}
      >
        Pan to Ankara
      </button>
      <button
        type="button"
        data-testid="map-floating-locate"
        aria-label="Use my location"
        aria-disabled={locating || undefined}
        onClick={() => onLocate?.()}
      >
        Locate
      </button>
      <span data-testid="community-spot-marker-count">{spots.length}</span>
      <span data-testid="stub-map-selection">{selectionSummary}</span>
      {destinationMarker ? (
        <div data-testid="destination-marker">{destinationMarker.label}</div>
      ) : null}
      {municipalFacilities.map((facility) => (
        <button
          key={facility.id}
          type="button"
          data-testid="municipal-facility-marker"
          onClick={() => onSelectMunicipalFacility?.(facility.id)}
        >
          {facility.displayName}
        </button>
      ))}
    </div>
    );
  },
}));

const facility = {
  id: '00000000-0000-0000-0000-000000000901',
  displayName: 'Konak Katli Otoparki',
  operatorName: 'IZELMAN A.S.',
  facilityType: 'OFF_STREET',
  addressText: 'Konak, Izmir',
  latitude: 38.4237,
  longitude: 27.1428,
  capacityTotal: 100,
  availableSpaces: 42,
  availabilityFreshness: 'LIVE',
  dataUpdatedAt: '2026-09-04T10:00:00Z',
  sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
  attribution: 'Includes public sector information licensed under CC BY 4.0.',
};

const farFacility = {
  ...facility,
  id: '00000000-0000-0000-0000-000000000902',
  displayName: 'Alsancak Liman Otoparki',
  latitude: 38.45,
  longitude: 27.2,
};

function discoveryResponse(overrides: Record<string, unknown> = {}) {
  const response = {
    facilities: [facility],
    municipalTotalInScope: 1,
    municipalHiddenCount: 0,
    communitySpotCountInScope: null,
    ...overrides,
  };
  // Each reading is served 30 s old, as the server publishes it: the page ages cached
  // occupancy against the clock (#669), so the fixed fixture time would read as minutes old.
  const observedAt = new Date(Date.now() - 30_000).toISOString();
  return {
    ...response,
    facilities: (response.facilities as Record<string, unknown>[]).map((item) => ({
      ...item,
      dataUpdatedAt: observedAt,
    })),
  };
}

function grantedPosition(lat: number, lng: number, accuracy = 10): GeolocationPosition {
  return {
    coords: {
      latitude: lat,
      longitude: lng,
      accuracy,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
      toJSON() {
        return this;
      },
    },
    timestamp: Date.now(),
    toJSON() {
      return this;
    },
  } as GeolocationPosition;
}

describe('PublicExplorePage', () => {
  const getCurrentPosition = vi.fn();

  beforeEach(() => {
    getCurrentPosition.mockReset();
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () =>
        HttpResponse.json({ mode: 'CLOSED' }),
      ),
    );
  });

  // #739: the waiting page's "Explore without an account" leaves the restore running. When it then
  // succeeds, this tab is signed in, so the header offers the app, not sign-in.
  it('offers the map instead of sign-in once the session is back', async () => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse()),
      ),
    );
    const { runtime } = renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    const header = await screen.findByRole('banner');
    expect(within(header).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');

    // What a successful refresh does with the restored session.
    act(() => {
      const store = runtime.authStore.getState();
      store.restoreSession(store.sessionEpoch, 'restored-token', {
        id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
        email: 'driver@parkio.dev',
        status: 'ACTIVE',
        roles: ['USER'],
      });
    });

    expect(within(header).getByRole('link', { name: 'Go to map' })).toHaveAttribute('href', '/map');
    expect(within(header).queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
  });

  // Without an account there is no profile that could hold them.
  it('keeps help, contact, the terms and the privacy policy behind one button of the header (PG-10)', async () => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse()),
      ),
    );
    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    const user = userEvent.setup();
    const header = await screen.findByRole('banner');
    const toggle = within(header).getByText('Help and contact').closest('summary')!;
    const address = within(header).getByText(SUPPORT_CONTACT_EMAIL);
    expect(address).not.toBeVisible();

    await user.click(toggle);
    expect(address).toBeVisible();
    expect(address).toHaveAttribute('href', `mailto:${SUPPORT_CONTACT_EMAIL}`);
    expect(within(header).getByRole('link', { name: 'Terms' })).toHaveAttribute('href', 'https://parkio.dev/terms/');
    expect(within(header).getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute(
      'href',
      'https://parkio.dev/privacy/',
    );

    within(header).getByRole('link', { name: 'Terms' }).focus();
    await user.keyboard('{Escape}');
    expect(address).not.toBeVisible();
    expect(toggle).toHaveFocus();

    await user.click(toggle);
    expect(address).toBeVisible();
    await user.click(screen.getByTestId('public-explore-destination-search'));
    expect(address).not.toBeVisible();
  });

  it('puts the page heading and the map in the main landmark', async () => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse()),
      ),
    );
    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });

    const main = await screen.findByRole('main');
    expect(within(main).getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(within(main).queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.getByRole('banner')).toBeInTheDocument();
  });

  describe('the number of car parks of an answer (AY-5)', () => {
    const speaking = () => screen.getAllByRole('status').filter((status) => status.textContent);

    it('is told once, by a status that was there before the answer', async () => {
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, async () => {
          await held;
          return HttpResponse.json(discoveryResponse({ facilities: [facility, farFacility], municipalTotalInScope: 2 }));
        }),
      );
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByTestId('public-explore-loading');
      const waiting = screen.getAllByRole('status');

      answer();
      await screen.findAllByTestId('municipal-facility-marker');
      expect(speaking().map((status) => status.textContent)).toEqual(['2 parking facilities']);
      expect(waiting).toContain(speaking()[0]);
    });

    it('is left to the words that say that there are none', async () => {
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          HttpResponse.json(discoveryResponse({ facilities: [], municipalTotalInScope: 0 })),
        ),
      );
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const empty = await screen.findByTestId('public-explore-empty');
      expect(speaking()).toEqual([empty]);
    });

    it('is not added to the news that a Retry has loaded them', async () => {
      let available = false;
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          available
            ? HttpResponse.json(discoveryResponse())
            : HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 }),
        ),
      );
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 4000 });
      available = true;
      await userEvent.setup().click(retry);
      await screen.findByTestId('municipal-facility-marker');
      await waitFor(() =>
        expect(speaking().map((status) => status.textContent)).toEqual(['Parking data loaded.']),
      );
    });

    it('is told again for the next search after a Retry', async () => {
      let available = false;
      getCurrentPosition.mockImplementation((success: PositionCallback) => {
        success(grantedPosition(38.45, 27.2));
      });
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, ({ request }) => {
          if (!available) return HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 });
          const located = new URL(request.url).searchParams.get('lat') === '38.45';
          return HttpResponse.json(discoveryResponse(located ? { facilities: [facility, farFacility] } : {}));
        }),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 4000 });
      available = true;
      await user.click(retry);
      await screen.findByTestId('municipal-facility-marker');

      await user.click(screen.getByTestId('map-floating-locate'));

      await waitFor(() =>
        expect(speaking().map((status) => status.textContent)).toEqual(['2 parking facilities']),
      );
    });
  });

  describe('a place outside the cities with car parks (PG-7)', () => {
    const COVERED = 'Car park information covers Izmir and Istanbul for now.';

    /** Car parks around İzmir only; the visitor's position is in Ankara. */
    async function locateInAnkara() {
      getCurrentPosition.mockImplementation((success: PositionCallback) => {
        success(grantedPosition(39.9334, 32.8597));
      });
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, ({ request }) =>
          HttpResponse.json(
            new URL(request.url).searchParams.get('lat')?.startsWith('39')
              ? discoveryResponse({ facilities: [], municipalTotalInScope: 0 })
              : discoveryResponse(),
          ),
        ),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByTestId('municipal-facility-marker');
      await user.click(screen.getByTestId('map-floating-locate'));
      return { user, empty: await screen.findByTestId('public-explore-empty') };
    }

    it('names the cities and leads back to İzmir, with the keyboard too', async () => {
      const { user, empty } = await locateInAnkara();
      expect(empty).toHaveTextContent(COVERED);
      // Neither moving on by some streets nor signing in finds car parks there.
      expect(empty).not.toHaveTextContent('sign in');

      screen.getByRole('button', { name: 'Show Izmir' }).focus();
      await user.keyboard('{Enter}');

      expect(await screen.findByTestId('municipal-facility-marker')).toBeInTheDocument();
      expect(mapRenders.at(-1)).toMatchObject({ center: { lat: 38.4237, lng: 27.1428 }, zoom: 12 });
      await waitFor(() => expect(screen.getByTestId('public-explore-discovery-summary')).toHaveFocus());
      expect(screen.queryByRole('button', { name: 'Show Izmir' })).not.toBeInTheDocument();
    });

    it('names them under the notice of a map that did not load too', async () => {
      const { user } = await locateInAnkara();
      await user.click(screen.getByTestId('fail-map-style'));

      expect(screen.getByRole('alert')).toHaveTextContent(COVERED);
      expect(screen.getByRole('button', { name: 'Show Izmir' })).toBeInTheDocument();
    });

    it('keeps the advice for a place near a covered city', async () => {
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          HttpResponse.json(discoveryResponse({ facilities: [], municipalTotalInScope: 0 })),
        ),
      );
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });

      const empty = await screen.findByTestId('public-explore-empty');
      expect(empty).toHaveTextContent('Try another location or sign in for a wider search.');
      expect(empty).not.toHaveTextContent(COVERED);
      expect(screen.queryByRole('button', { name: 'Show Izmir' })).not.toBeInTheDocument();
    });
  });

  describe('choosing a car park with the keyboard (AY-6)', () => {
    async function explore() {
      let facilities: unknown[] = [facility, farFacility];
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          HttpResponse.json(discoveryResponse({ facilities, municipalTotalInScope: facilities.length })),
        ),
      );
      const { queryClient } = renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const refreshTo = async (next: unknown[]) => {
        facilities = next;
        await act(() => queryClient.refetchQueries({ queryKey: ['public-explore'] }));
      };
      const markers = await screen.findAllByTestId('municipal-facility-marker');
      return { user: userEvent.setup(), markers, refreshTo };
    }
    const card = () => screen.queryByTestId('selected-municipal-facility-preview');

    it('moves to its card, and Escape goes back to the marker', async () => {
      const { user, markers } = await explore();
      act(() => markers[1].focus());
      await user.keyboard('{Enter}');
      expect(card()).toHaveFocus();
      expect(card()).toHaveAccessibleName('Selected municipal facility: Alsancak Liman Otoparki');

      await user.keyboard('{Escape}');
      expect(card()).not.toBeInTheDocument();
      expect(markers[1]).toHaveFocus();
    });

    it('goes back to the row of the list, when that stands in for the map, from the close button', async () => {
      const { user } = await explore();
      await user.click(screen.getByTestId('fail-map-style'));
      const [row] = await screen.findAllByTestId('public-explore-list-item');
      act(() => row.focus());
      await user.keyboard('{Enter}');
      expect(card()).toHaveFocus();

      const close = screen.getByRole('button', { name: 'Close preview' });
      act(() => close.focus());
      await user.keyboard('{Enter}');
      expect(card()).not.toBeInTheDocument();
      expect(row).toHaveFocus();
    });

    it('goes to the number of car parks when the marker has gone in the meantime', async () => {
      const { user, markers } = await explore();
      act(() => markers[0].focus());
      await user.keyboard('{Enter}');
      expect(card()).toHaveFocus();
      // The list takes the place of the markers.
      act(() => screen.getByTestId('fail-map-style').click());
      expect(markers[0]).not.toBeInTheDocument();

      await user.keyboard('{Escape}');
      expect(card()).not.toBeInTheDocument();
      expect(screen.getByTestId('public-explore-discovery-summary')).toHaveFocus();
    });

    it('goes to the number of car parks when the next answer takes the card away', async () => {
      const { user, markers, refreshTo } = await explore();
      act(() => markers[0].focus());
      await user.keyboard('{Enter}');
      expect(card()).toHaveFocus();

      await refreshTo([farFacility]);

      await waitFor(() => expect(card()).not.toBeInTheDocument());
      expect(screen.getByTestId('public-explore-discovery-summary')).toHaveFocus();
    });

    it('stays in the search field when the next answer takes the card away', async () => {
      const { user, markers, refreshTo } = await explore();
      await user.click(markers[0]);
      await user.click(screen.getByRole('combobox'));

      await refreshTo([farFacility]);

      await waitFor(() => expect(card()).not.toBeInTheDocument());
      expect(screen.getByRole('combobox')).toHaveFocus();
    });

    it('leaves the focus alone after a click, and says which car park was chosen', async () => {
      const { user, markers } = await explore();
      await user.click(markers[0]);
      expect(card()).toBeInTheDocument();
      expect(markers[0]).toHaveFocus();
      expect(screen.getByTestId('stub-map-selection')).toHaveTextContent(
        'Selected municipal facility: Konak Katli Otoparki',
      );
    });

    it('keeps the card when Escape is meant for the search field', async () => {
      const { user, markers } = await explore();
      await user.click(markers[0]);
      await user.click(screen.getByRole('combobox'));
      await user.keyboard('{Escape}');
      expect(card()).toBeInTheDocument();
    });
  });

  describe('a car park searched by its name', () => {
    const card = () => screen.queryByTestId('selected-municipal-facility-preview');
    const field = () => screen.getByRole('combobox', { name: 'Search destination' });

    /** Chooses it in the search field. `release` lets the car parks around it come. */
    async function choose(around: unknown[], byKey = false) {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, async ({ request }) => {
          if (new URL(request.url).searchParams.get('lat') !== String(farFacility.latitude)) {
            return HttpResponse.json(discoveryResponse());
          }
          await released;
          return HttpResponse.json(discoveryResponse({ facilities: around, municipalTotalInScope: around.length }));
        }),
        http.get(`${API_BASE}/public/geocoding/search`, () =>
          HttpResponse.json({
            results: [
              {
                id: `car-park:${farFacility.id}`,
                displayName: `${farFacility.displayName}, Konak, İzmir`,
                primary: farFacility.displayName,
                secondary: 'Konak, İzmir',
                kind: 'CAR_PARK',
                facilityId: farFacility.id,
                lat: farFacility.latitude,
                lng: farFacility.longitude,
              },
            ],
          }),
        ),
      );
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const user = userEvent.setup();
      expect(await screen.findByRole('button', { name: facility.displayName })).toBeInTheDocument();
      await user.type(field(), 'Alsancak');
      const option = await screen.findByRole('option', { name: /Alsancak Liman/ });
      await (byKey ? user.keyboard('{ArrowDown}{Enter}') : user.click(option));
      // Until the car parks around it are there, the flag says where it is.
      expect(screen.getByTestId('destination-marker')).toHaveTextContent(farFacility.displayName);
      return { user, release };
    }

    // The field opens the keyboard of a phone.
    it.each([
      ['the field after a key in it', true, field],
      ['the number of car parks after a press', false, () => screen.getByTestId('public-explore-discovery-summary')],
    ])('opens its card without the flag that would cover its pin, and Escape leads to %s', async (_, byKey, place) => {
      const { user, release } = await choose([farFacility], byKey);
      release();

      await waitFor(() => expect(card()).toHaveFocus());
      expect(card()).toHaveAccessibleName('Selected municipal facility: Alsancak Liman Otoparki');
      expect(screen.queryByTestId('destination-marker')).not.toBeInTheDocument();

      await user.keyboard('{Escape}');
      expect(card()).not.toBeInTheDocument();
      expect(place()).toHaveFocus();
    });

    it('keeps the flag, and opens nothing, when the answer does not hold it', async () => {
      const { release } = await choose([facility]);
      release();

      expect(await screen.findByRole('button', { name: facility.displayName })).toBeInTheDocument();
      expect(screen.getByTestId('destination-marker')).toHaveTextContent(farFacility.displayName);
      expect(card()).not.toBeInTheDocument();
      expect(field()).toHaveFocus();
    });

    it('leaves the focus to a visitor who types on before the card is there', async () => {
      const { user, release } = await choose([farFacility]);
      await user.type(field(), ' 2');
      release();

      await waitFor(() => expect(card()).toBeInTheDocument());
      expect(field()).toHaveFocus();
    });
  });

  it('says that a car park is closed, on its card and in the list without a map (DQ-1)', async () => {
    const closed = {
      ...facility,
      accessClassification: 'PUBLIC',
      openState: 'CLOSED',
      availableSpaces: null,
      availabilityFreshness: 'UNAVAILABLE',
    };
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse({ facilities: [closed] })),
      ),
    );
    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('municipal-facility-marker'));
    expect(screen.getByTestId('municipal-closed')).toHaveTextContent('Closed now');
    expect(screen.queryByText('Public access')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('fail-map-style'));
    expect(await screen.findByTestId('public-explore-list-item')).toHaveAccessibleName(
      'Konak Katli Otoparki Closed now',
    );
  });

  it.each([
    ['keeps', 'desktop', true],
    ['hides', 'phone', false],
  ])('%s the map controls on a %s while a car park is selected', async (_, __, isDesktop) => {
    // The tests run without matchMedia (test/setup.ts), so there is nothing to spy on.
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({
          matches: query === DESKTOP_QUERY && isDesktop,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    try {
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          HttpResponse.json(discoveryResponse()),
        ),
      );
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      expect(mapRenders.at(-1)?.showFloatingControls).toBe(true);

      await userEvent.click((await screen.findAllByTestId('municipal-facility-marker'))[0]);

      await waitFor(() => expect(mapRenders.at(-1)?.showFloatingControls).toBe(isDesktop));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // #811: a direct load of /explore restores the session. Until that settles the header offers
  // neither sign-in nor the map, so a signed-in visitor never sees "Sign in" flash.
  describe('while a direct load restores the session', () => {
    const restoredUser = {
      id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
      email: 'driver@parkio.dev',
      status: 'ACTIVE',
      roles: ['USER'],
    } as const;

    async function renderRestoringExplore() {
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          HttpResponse.json(discoveryResponse()),
        ),
      );
      const runtime = createTestAppRuntime(createTestQueryClient(), ['/explore'], {
        bootstrapPending: true,
      });
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'], runtime });
      const header = await screen.findByRole('banner');
      return { runtime, header };
    }

    it('offers neither sign-in nor the map, then the map once the session is back', async () => {
      const { runtime, header } = await renderRestoringExplore();

      expect(within(header).queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
      expect(within(header).queryByRole('link', { name: 'Go to map' })).not.toBeInTheDocument();
      // The page itself does not wait for the restore.
      expect(await screen.findByTestId('public-explore-map')).toBeInTheDocument();

      act(() => {
        const store = runtime.authStore.getState();
        store.restoreSession(store.sessionEpoch, 'restored-token', {
          ...restoredUser,
          roles: [...restoredUser.roles],
        });
        store.endBootstrap();
      });

      expect(within(header).getByRole('link', { name: 'Go to map' })).toHaveAttribute('href', '/map');
      expect(within(header).queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
    });

    it('offers sign-in once the restore finds no session', async () => {
      const { runtime, header } = await renderRestoringExplore();

      act(() => runtime.authStore.getState().endBootstrap());

      expect(within(header).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
      expect(within(header).queryByRole('link', { name: 'Go to map' })).not.toBeInTheDocument();
    });

    it('closes a sign-in gate opened during the restore once the session is back', async () => {
      const { runtime } = await renderRestoringExplore();

      await userEvent.click(await screen.findByTestId('public-explore-contribute-cta'));
      expect(await screen.findByTestId('auth-gate-dialog')).toBeInTheDocument();

      act(() => {
        const store = runtime.authStore.getState();
        store.restoreSession(store.sessionEpoch, 'restored-token', {
          ...restoredUser,
          roles: [...restoredUser.roles],
        });
      });

      await waitFor(() =>
        expect(screen.queryByTestId('auth-gate-dialog')).not.toBeInTheDocument(),
      );
    });

    it('keeps the gate open when the restore finds no session', async () => {
      const { runtime } = await renderRestoringExplore();

      await userEvent.click(await screen.findByTestId('public-explore-contribute-cta'));
      expect(await screen.findByTestId('auth-gate-dialog')).toBeInTheDocument();

      act(() => runtime.authStore.getState().endBootstrap());

      expect(screen.getByTestId('auth-gate-dialog')).toBeInTheDocument();
    });

    it('offers sign-in while the restore waits for the server', async () => {
      const { runtime, header } = await renderRestoringExplore();

      // A slow or failing server: the restore keeps trying, and the visitor can still sign in.
      act(() => runtime.authStore.getState().markRestorePending());

      expect(within(header).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    });
  });

  it('shows contribution CTA that opens AuthGate without private route fetches', async () => {
    const privateUpload = vi.fn();
    const privateNearby = vi.fn();
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse()),
      ),
      http.get(`${API_BASE}/parking/spots/nearby`, () => {
        privateNearby();
        return HttpResponse.json([]);
      }),
      http.get(`${API_BASE}/media/upload*`, () => {
        privateUpload();
        return HttpResponse.json({});
      }),
      http.post(`${API_BASE}/parking/spots`, () => {
        privateUpload();
        return HttpResponse.json({});
      }),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    expect(await screen.findByTestId('public-explore-contribute-cta')).toHaveTextContent(
      'Share a spot',
    );
    expect(screen.getByTestId('public-explore-contribute-support')).toHaveTextContent(
      'Contribute to the community',
    );
    await userEvent.click(screen.getByTestId('public-explore-contribute-cta'));
    expect(await screen.findByTestId('auth-gate-dialog')).toHaveAttribute(
      'data-auth-gate-intent',
      'contribute',
    );
    expect(screen.getByTestId('auth-gate-dialog')).toHaveTextContent('Share a spot');
    expect(screen.getByTestId('auth-gate-dialog')).toHaveTextContent(
      'Add a new parking spot to the Parkio community and discover spots shared by other users. Sign in to continue.',
    );
    expect(screen.getByTestId('auth-gate-register')).toHaveTextContent('About registration');
    expect(screen.queryByText(/^Create account$/)).not.toBeInTheDocument();
    expect(privateNearby).not.toHaveBeenCalled();
    expect(privateUpload).not.toHaveBeenCalled();
    expect(screen.getByTestId('community-spot-marker-count')).toHaveTextContent('0');
    expect(screen.queryByTestId('community-aggregate-teaser')).not.toBeInTheDocument();
  });

  it('counts only renderable municipal markers and never shows a mismatched visible summary', async () => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(
          discoveryResponse({
            facilities: [
              facility,
              farFacility,
              {
                ...facility,
                id: '00000000-0000-0000-0000-000000000903',
                displayName: 'Broken coords',
                latitude: Number.NaN,
                longitude: 27.1,
              },
            ],
            municipalTotalInScope: 9,
            municipalHiddenCount: 5,
          }),
        ),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    expect(await screen.findByTestId('public-explore-discovery-summary')).toHaveTextContent(
      '2 parking facilities',
    );
    expect(screen.getByTestId('municipal-hidden-teaser')).toHaveTextContent('+5 more');
    // At least 24 px high, as WCAG 2.5.8 asks of a target (X-17).
    expect(screen.getByTestId('municipal-hidden-teaser')).toHaveClass('min-h-6');
    expect(screen.getAllByTestId('municipal-facility-marker')).toHaveLength(2);
  });

  it.each([
    ['its page', { sourceListDate: '2022-11-25' }, '/facilities/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'],
    ['the map, where an older server has no page for it', {}, '/map'],
  ])('leads from an İZELMAN street through the sign-in to %s (PG-23)', async (_, added, target) => {
    const roadside = {
      ...added,
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      displayName: 'Alsancak roadside sample',
      operatorName: 'İZELMAN A.Ş.',
      facilityType: 'ON_STREET',
      addressText: 'Alsancak',
      latitude: 38.438,
      longitude: 27.142,
      capacityTotal: 18,
      availableSpaces: null,
      availabilityFreshness: 'UNAVAILABLE',
      dataUpdatedAt: '2022-11-25T00:00:00Z',
      sourceLabel: 'İZELMAN roadside',
      attribution: 'İzmir Metropolitan Municipality / İZELMAN A.Ş.',
      accessClassification: 'UNKNOWN',
    };
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(
          discoveryResponse({
            facilities: [roadside],
            municipalTotalInScope: 48,
            municipalHiddenCount: 47,
          }),
        ),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    expect(await screen.findByTestId('municipal-facility-marker')).toHaveTextContent(
      'Alsancak roadside sample',
    );
    await userEvent.click(screen.getByTestId('municipal-facility-marker'));
    const preview = await screen.findByTestId('selected-municipal-facility-preview');
    expect(preview).toHaveTextContent('Alsancak roadside sample');
    expect(screen.getByTestId('facility-kind')).toHaveTextContent('Municipal parking');
    expect(screen.getByTestId('municipal-access-restriction')).toBeInTheDocument();
    expect(screen.getByTestId('municipal-occupancy-status')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('municipal-facility-view-details'));
    expect(await screen.findByTestId('auth-gate-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('auth-gate-dialog')).toHaveAttribute(
      'data-auth-gate-intent',
      'facilityDetail',
    );
    expect(screen.getByTestId('auth-gate-login')).toHaveAttribute(
      'href',
      `/login?return=${encodeURIComponent(target)}`,
    );
  });

  it('renders the canonical product map and gates full detail behind AuthGate', async () => {
    const listCalls = vi.fn();
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, ({ request }) => {
        listCalls(new URL(request.url).searchParams);
        return HttpResponse.json(discoveryResponse());
      }),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });

    expect(await screen.findByTestId('public-explore-product')).toBeInTheDocument();
    expect(await screen.findByTestId('map-floating-locate')).toBeInTheDocument();
    expect(screen.queryByText('Read-only')).not.toBeInTheDocument();
    expect(screen.queryByText('Salt okunur')).not.toBeInTheDocument();
    expect(screen.queryByText(/salt okunur/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('public-explore-locate')).not.toBeInTheDocument();
    expect(screen.getAllByLabelText('Use my location')).toHaveLength(1);
    expect(getCurrentPosition).not.toHaveBeenCalled();

    await waitFor(() => expect(listCalls).toHaveBeenCalled());
    const params = listCalls.mock.calls[0]![0] as URLSearchParams;
    expect(params.get('limit')).toBe('6');
    expect(params.get('radiusMeters')).toBe('5000');
    expect(params.get('lat')).toBeTruthy();
    expect(params.get('lng')).toBeTruthy();

    await userEvent.click(await screen.findByRole('button', { name: facility.displayName }));
    const preview = await screen.findByTestId('selected-municipal-facility-preview');
    expect(preview).toHaveTextContent(facility.displayName);
    expect(preview).not.toHaveTextContent(/km|m\b/i);
    expect(screen.queryByTestId('auth-gate-dialog')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('municipal-facility-view-details'));
    expect(await screen.findByTestId('auth-gate-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('auth-gate-dialog')).toHaveAttribute(
      'data-auth-gate-intent',
      'facilityDetail',
    );
    expect(screen.getByTestId('auth-gate-register')).toHaveTextContent('About registration');
    expect(screen.queryByText('Create account')).not.toBeInTheDocument();
    expect(screen.getByTestId('auth-gate-registration-support')).toHaveTextContent(
      'New account registration will open soon.',
    );
    expect(screen.queryByText(/salt okunur|read-only/i)).not.toBeInTheDocument();

    expect(screen.getByTestId('community-spot-marker-count')).toHaveTextContent('0');
  });

  it('opens a car park on an outside map without asking a visitor to sign in (question c)', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
    );
    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await userEvent.click(await screen.findByRole('button', { name: facility.displayName }));

    await userEvent.click(await screen.findByTestId('municipal-facility-open-in-maps'));

    expect(open).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`mlat=${facility.latitude}&mlon=${facility.longitude}`),
      '_blank',
      'noopener,noreferrer',
    );
    expect(screen.queryByTestId('auth-gate-dialog')).not.toBeInTheDocument();
    open.mockRestore();
  });

  it('does not show preview distance until geolocation succeeds', async () => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse({ facilities: [facility, farFacility] })),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await userEvent.click(await screen.findByRole('button', { name: facility.displayName }));
    expect(await screen.findByTestId('selected-municipal-facility-preview')).not.toHaveTextContent(
      /km|m\b/i,
    );
  });

  it('keeps distance absent when location permission is denied', async () => {
    getCurrentPosition.mockImplementation((_success: PositionCallback, error?: PositionErrorCallback) => {
      error?.({
        code: 1,
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
        message: 'denied',
      } as GeolocationPositionError);
    });
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse()),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByTestId('public-explore-map');
    await userEvent.click(screen.getByTestId('map-floating-locate'));
    expect(await screen.findByTestId('public-explore-location-feedback')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: facility.displayName }));
    expect(await screen.findByTestId('selected-municipal-facility-preview')).not.toHaveTextContent(
      /km|m\b/i,
    );
  });

  it.each([
    ['takes too long', { code: 3 }, 'We could not determine your location. You can search manually.'],
    ['cannot be found', { code: 2 }, 'We could not determine your location. You can search manually.'],
    ['is refused', { code: 1 }, 'Location permission was not granted. You can search manually.'],
  ])('says why there is no position when it %s (WM-10)', async (_, failure, message) => {
    getCurrentPosition.mockImplementation((_success: PositionCallback, error?: PositionErrorCallback) => {
      error?.({ ...failure, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError);
    });
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
    );
    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await userEvent.click(await screen.findByTestId('map-floating-locate'));

    expect(await screen.findByTestId('public-explore-location-feedback')).toHaveTextContent(message);
  });

  it('says when the browser has no location service (WM-10)', async () => {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined });
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
    );
    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await userEvent.click(await screen.findByTestId('map-floating-locate'));

    expect(await screen.findByTestId('public-explore-location-feedback')).toHaveTextContent(
      'Geolocation is not available in this browser. You can search manually.',
    );
  });

  it('fans out the municipal markers on /explore, below the search and discovery stack', async () => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
    );
    mapRenders.length = 0;

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByRole('button', { name: facility.displayName });

    const last = mapRenders.at(-1)!;
    expect(last.fanOutMunicipalMarkers).toBe(true);
    const overlay = last.topOverlayRef?.current;
    expect(overlay).toBeInstanceOf(HTMLElement);
    expect(within(overlay!).getByTestId('public-explore-destination-search')).toBeInTheDocument();
    expect(within(overlay!).getByTestId('public-explore-discovery-summary')).toBeInTheDocument();
  });

  it('selects, previews and opens car parks at one point with their own coordinates', async () => {
    // Two car parks at one point fan out on the map; the page keeps both facilities as the API sent them.
    const twin = { ...farFacility, id: '00000000-0000-0000-0000-000000000903', displayName: 'Alsancak Liman Otoparki B' };
    getCurrentPosition.mockImplementation((success: PositionCallback) => {
      success(grantedPosition(38.4237, 27.1428));
    });
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse({ facilities: [farFacility, twin], municipalTotalInScope: 2 })),
      ),
    );
    mapRenders.length = 0;

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByRole('button', { name: twin.displayName });
    await userEvent.click(screen.getByTestId('map-floating-locate'));
    await waitFor(() => expect(getCurrentPosition).toHaveBeenCalled());

    await userEvent.click(await screen.findByRole('button', { name: twin.displayName }));
    const preview = await screen.findByTestId('selected-municipal-facility-preview');
    expect(preview).toHaveTextContent(twin.displayName);
    // The distance runs from the user to the car park's own coordinates, (38.45, 27.2): 5,777 m.
    expect(preview).toHaveTextContent(/5\.8 km/);

    for (const render of mapRenders) {
      for (const shown of render.municipalFacilities) {
        expect([shown.latitude, shown.longitude]).toEqual([38.45, 27.2]);
      }
    }

    await userEvent.click(screen.getByTestId('municipal-facility-view-details'));
    expect(await screen.findByTestId('auth-gate-dialog')).toHaveAttribute('data-auth-gate-intent', 'facilityDetail');
  });

  it('shows distance from the real user position after locate succeeds', async () => {
    getCurrentPosition.mockImplementation((success: PositionCallback) => {
      success(grantedPosition(38.45, 27.2));
    });
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse({ facilities: [facility, farFacility] })),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByTestId('public-explore-map');
    await userEvent.click(screen.getByTestId('map-floating-locate'));
    await waitFor(() => expect(getCurrentPosition).toHaveBeenCalled());

    await userEvent.click(await screen.findByRole('button', { name: farFacility.displayName }));
    const preview = await screen.findByTestId('selected-municipal-facility-preview');
    expect(preview).toHaveTextContent(/m|km/i);
  });

  it('requests geolocation only after the floating locate control and refetches with bounded coords', async () => {
    const listCalls = vi.fn();
    getCurrentPosition.mockImplementation((success: PositionCallback) => {
      success(grantedPosition(38.45, 27.2));
    });

    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, ({ request }) => {
        listCalls(Object.fromEntries(new URL(request.url).searchParams.entries()));
        return HttpResponse.json(discoveryResponse());
      }),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByTestId('public-explore-map');
    expect(getCurrentPosition).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('map-floating-locate'));
    await waitFor(() => expect(getCurrentPosition).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(listCalls.mock.calls.some((call) => call[0].lat === '38.45')).toBe(true);
    });
    const located = listCalls.mock.calls.find((call) => call[0].lat === '38.45')![0];
    expect(located.lng).toBe('27.2');
    expect(Number(located.limit)).toBeLessThanOrEqual(6);
    expect(Number(located.radiusMeters)).toBeLessThanOrEqual(5000);
  });

  it.each([
    [5_000, 12, true],
    [1_000, 15, false],
    [30, 15, false],
  ])('shows a position known to %d m at zoom %d and says when it is only approximate (WM-22)', async (accuracy, zoom, said) => {
    getCurrentPosition.mockImplementation((success: PositionCallback) => {
      success(grantedPosition(38.45, 27.2, accuracy));
    });
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
    );
    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByTestId('public-explore-map');
    await userEvent.click(screen.getByTestId('map-floating-locate'));

    await waitFor(() => expect(mapRenders.at(-1)?.center).toEqual({ lat: 38.45, lng: 27.2 }));
    expect(mapRenders.at(-1)).toMatchObject({ zoom, frameMaxZoom: zoom });
    const feedback = screen.queryByTestId('public-explore-location-feedback');
    if (!said) {
      expect(feedback).not.toBeInTheDocument();
      return;
    }
    expect(feedback).toHaveTextContent(
      'Your location is only approximate. Search for a place for more accurate results.',
    );

    // It speaks of the search around the position only.
    await userEvent.click(screen.getByTestId('user-drags-map'));
    await userEvent.click(await screen.findByTestId('public-explore-search-area'));
    expect(screen.queryByTestId('public-explore-location-feedback')).not.toBeInTheDocument();
    expect(mapRenders.at(-1)?.frameMaxZoom).toBeUndefined();
  });

  it('goes back to an approximate position at city level when the destination is cleared (WM-22)', async () => {
    getCurrentPosition.mockImplementation((success: PositionCallback) => {
      success(grantedPosition(38.45, 27.2, 5_000));
    });
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
      http.get(`${API_BASE}/public/geocoding/search`, () =>
        HttpResponse.json({
          results: [
            { id: 'dest-1', displayName: 'Forum Bornova', primary: 'Forum Bornova', secondary: 'Bornova, İzmir', lat: 38.46, lng: 27.22 },
          ],
        }),
      ),
    );
    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByTestId('public-explore-map');
    await userEvent.click(screen.getByTestId('map-floating-locate'));
    await screen.findByTestId('public-explore-location-feedback');
    await userEvent.type(screen.getByRole('combobox', { name: 'Search destination' }), 'Forum');
    await userEvent.click(await screen.findByRole('option', { name: /Forum Bornova/ }));
    expect(screen.queryByTestId('public-explore-location-feedback')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('place-search-clear'));

    expect(mapRenders.at(-1)).toMatchObject({ center: { lat: 38.45, lng: 27.2 }, zoom: 12, frameMaxZoom: 12 });
  });

  describe('while locate waits for its answer (WM-2)', () => {
    async function pressLocateAndWait() {
      const answer: { fix: () => Promise<void>; fail: () => Promise<void> } = {
        fix: () => Promise.resolve(),
        fail: () => Promise.resolve(),
      };
      getCurrentPosition.mockImplementation((success: PositionCallback, error?: PositionErrorCallback) => {
        answer.fix = () => act(async () => success(grantedPosition(38.45, 27.2)));
        answer.fail = () =>
          act(async () =>
            error?.({ code: 2, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError),
          );
      });
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
        http.get(`${API_BASE}/public/geocoding/search`, () =>
          HttpResponse.json({
            results: [
              {
                id: 'dest-1',
                displayName: 'Forum Bornova',
                primary: 'Forum Bornova',
                secondary: 'Bornova, İzmir',
                lat: 38.46,
                lng: 27.22,
              },
            ],
          }),
        ),
      );
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByTestId('public-explore-map');
      await userEvent.click(screen.getByTestId('map-floating-locate'));
      // The real button swallows a second press (MapFloatingControls.test.tsx).
      expect(screen.getByTestId('map-floating-locate')).toHaveAttribute('aria-disabled', 'true');
      return answer;
    }

    it('keeps the destination the visitor chose meanwhile, and the button works again', async () => {
      const answer = await pressLocateAndWait();
      await userEvent.type(screen.getByRole('combobox', { name: 'Search destination' }), 'Forum');
      await userEvent.click(await screen.findByRole('option', { name: /Forum Bornova/ }));
      expect(screen.getByTestId('destination-marker')).toHaveTextContent('Forum Bornova');

      await answer.fix();

      expect(screen.getByTestId('map-floating-locate')).not.toHaveAttribute('aria-disabled');
      expect(screen.getByTestId('destination-marker')).toHaveTextContent('Forum Bornova');
      expect(screen.getByRole('combobox', { name: 'Search destination' })).toHaveValue('Forum Bornova');
      expect(mapRenders.at(-1)?.center).toEqual({ lat: 38.46, lng: 27.22 });

      // The next press is a new question.
      await userEvent.click(screen.getByTestId('map-floating-locate'));
      await answer.fix();
      expect(mapRenders.at(-1)?.center).toEqual({ lat: 38.45, lng: 27.2 });
      expect(screen.queryByTestId('destination-marker')).not.toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Search destination' })).toHaveValue('');
    });

    it('leaves the text and the list of a search the visitor is typing when the position comes', async () => {
      const answer = await pressLocateAndWait();
      await answer.fail();
      const field = screen.getByRole('combobox', { name: 'Search destination' });
      await userEvent.type(field, 'For');
      // Some browsers leave the focus in the field when a button is pressed.
      fireEvent.click(screen.getByTestId('map-floating-locate'));
      await userEvent.keyboard('um');
      await screen.findByRole('option', { name: /Forum Bornova/ });

      await answer.fix();

      expect(field).toHaveValue('Forum');
      expect(field).toHaveFocus();
      expect(screen.getByRole('option', { name: /Forum Bornova/ })).toBeInTheDocument();
    });

    it('leaves the list open that the visitor went back to when the position comes', async () => {
      const answer = await pressLocateAndWait();
      await answer.fail();
      const field = screen.getByRole('combobox', { name: 'Search destination' });
      await userEvent.type(field, 'Forum');
      await screen.findByRole('option', { name: /Forum Bornova/ });
      await userEvent.click(screen.getByTestId('map-floating-locate'));
      await userEvent.click(field);

      await answer.fix();

      expect(field).toHaveFocus();
      expect(screen.getByRole('option', { name: /Forum Bornova/ })).toBeInTheDocument();
    });

    it('takes the answer of a text typed before the button and searched after it', async () => {
      const answer = await pressLocateAndWait();
      await answer.fail();
      let answerSearch: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answerSearch = resolve;
      });
      server.use(
        http.get(`${API_BASE}/public/geocoding/search`, async () => {
          await held;
          return HttpResponse.json({
            results: [{ id: 'd', displayName: 'Forum', primary: 'Forum', secondary: 'İzmir', lat: 38.46, lng: 27.22 }],
          });
        }),
      );
      const field = screen.getByRole('combobox', { name: 'Search destination' });
      await userEvent.type(field, 'Forum');
      fireEvent.click(screen.getByTestId('map-floating-locate'));
      await userEvent.keyboard('{Enter}');

      await answer.fix();
      expect(field).toHaveValue('Forum');
      answerSearch();

      expect(await screen.findByTestId('destination-marker')).toHaveTextContent('Forum');
    });

    it('takes the single answer of a search typed after the button was pressed, also after the position', async () => {
      const answer = await pressLocateAndWait();
      let answerSearch: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answerSearch = resolve;
      });
      server.use(
        http.get(`${API_BASE}/public/geocoding/search`, async () => {
          await held;
          return HttpResponse.json({
            results: [{ id: 'd', displayName: 'Forum', primary: 'Forum', secondary: 'İzmir', lat: 38.46, lng: 27.22 }],
          });
        }),
      );
      const field = screen.getByRole('combobox', { name: 'Search destination' });
      await userEvent.type(field, 'Forum{Enter}');

      await answer.fix();
      expect(mapRenders.at(-1)?.center).toEqual({ lat: 38.45, lng: 27.2 });
      expect(field).toHaveValue('Forum');
      expect(field).toHaveFocus();

      answerSearch();
      expect(await screen.findByTestId('destination-marker')).toHaveTextContent('Forum');
      expect(mapRenders.at(-1)?.center).toEqual({ lat: 38.46, lng: 27.22 });
    });

    it('drops the single answer of a search typed before the button was pressed (WM-17)', async () => {
      const answer = await pressLocateAndWait();
      await answer.fail();
      let answerSearch: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answerSearch = resolve;
      });
      server.use(
        http.get(`${API_BASE}/public/geocoding/search`, async () => {
          await held;
          return HttpResponse.json({
            results: [{ id: 'd', displayName: 'Forum', primary: 'Forum', secondary: 'İzmir', lat: 38.46, lng: 27.22 }],
          });
        }),
      );
      await userEvent.type(screen.getByRole('combobox', { name: 'Search destination' }), 'Forum{Enter}');
      await userEvent.click(screen.getByTestId('map-floating-locate'));

      answerSearch();
      await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
      expect(screen.queryByTestId('destination-marker')).not.toBeInTheDocument();

      await answer.fix();
      expect(mapRenders.at(-1)?.center).toEqual({ lat: 38.45, lng: 27.2 });
    });

    it('says nothing about a position that fails after "Search this area"', async () => {
      const answer = await pressLocateAndWait();
      await userEvent.click(screen.getByTestId('user-drags-map'));
      await userEvent.click(await screen.findByTestId('public-explore-search-area'));

      await answer.fail();

      expect(screen.getByTestId('map-floating-locate')).not.toHaveAttribute('aria-disabled');
      expect(screen.queryByTestId('public-explore-location-feedback')).not.toBeInTheDocument();
      expect(mapRenders.at(-1)?.center).toEqual({ lat: 38.46, lng: 27.22 });
    });
  });

  it('sends the map back and frames it again when locate finds the position it already had', async () => {
    getCurrentPosition.mockImplementation((success: PositionCallback) => {
      success(grantedPosition(38.45, 27.2));
    });
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
    );
    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByTestId('public-explore-map');
    await userEvent.click(screen.getByTestId('map-floating-locate'));
    await waitFor(() => expect(mapRenders.at(-1)?.frameRevision).toContain('38.450000,27.200000'));
    await waitFor(() => expect(screen.getByTestId('map-floating-locate')).not.toHaveAttribute('aria-disabled'));
    const first = mapRenders.at(-1)!;

    // The user has panned away; the fix is the same, so the centre the map is given does not change.
    await userEvent.click(screen.getByTestId('map-floating-locate'));

    await waitFor(() => expect(getCurrentPosition).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mapRenders.at(-1)?.recenterRequest).not.toBe(first.recenterRequest));
    expect(mapRenders.at(-1)?.frameRevision).not.toBe(first.frameRevision);
  });

  it('shows municipal and community teasers and gates them without leaking hidden rows', async () => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(
          discoveryResponse({
            municipalTotalInScope: 10,
            municipalHiddenCount: 7,
            communitySpotCountInScope: 12,
          }),
        ),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    expect(await screen.findByTestId('public-explore-discovery-summary')).toHaveTextContent(
      '1 parking facility',
    );
    expect(screen.getByTestId('municipal-hidden-teaser')).toHaveTextContent('+7 more');
    expect(screen.getByTestId('community-aggregate-teaser')).toHaveTextContent(
      '12 community parking spots in this area',
    );
    expect(screen.getAllByTestId('municipal-facility-marker')).toHaveLength(1);
    expect(screen.getByTestId('community-spot-marker-count')).toHaveTextContent('0');

    await userEvent.click(screen.getByTestId('municipal-hidden-teaser'));
    expect(await screen.findByTestId('auth-gate-dialog')).toHaveAttribute(
      'data-auth-gate-intent',
      'municipalMore',
    );
    expect(screen.getByTestId('auth-gate-dialog')).toHaveTextContent('See every parking option');
    expect(screen.getByTestId('auth-gate-dialog')).not.toHaveTextContent(/nearby/i);
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));

    await userEvent.click(screen.getByTestId('community-aggregate-teaser'));
    expect(await screen.findByTestId('auth-gate-dialog')).toHaveAttribute(
      'data-auth-gate-intent',
      'community',
    );
  });

  it('suppresses community count when the privacy threshold returns null', async () => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(
          discoveryResponse({
            municipalHiddenCount: 0,
            communitySpotCountInScope: null,
          }),
        ),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByTestId('public-explore-map');
    expect(await screen.findByTestId('public-explore-discovery-summary')).toHaveTextContent(
      '1 parking facility',
    );
    expect(screen.queryByTestId('community-aggregate-teaser')).not.toBeInTheDocument();
    expect(screen.queryByTestId('municipal-hidden-teaser')).not.toBeInTheDocument();
    expect(screen.queryByText(/0 community/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('public-explore-contribute-support')).toHaveTextContent(
      'Contribute to the community',
    );
  });

  it('shows Turkish contribution CTA and AuthGate community explanation', async () => {
    await withLocale('tr');
    try {
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          HttpResponse.json(discoveryResponse({ communitySpotCountInScope: null })),
        ),
      );

      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      expect(await screen.findByTestId('public-explore-contribute-cta')).toHaveTextContent(
        'Park yeri paylaş',
      );
      expect(screen.getByTestId('public-explore-contribute-support')).toHaveTextContent(
        'Topluluğa katkıda bulun',
      );
      await userEvent.click(screen.getByTestId('public-explore-contribute-cta'));
      expect(await screen.findByTestId('auth-gate-dialog')).toHaveTextContent('Park yeri paylaş');
      expect(screen.getByTestId('auth-gate-dialog')).toHaveTextContent(
        'Parkio topluluğuna yeni bir park yeri ekleyebilir ve diğer kullanıcıların paylaştığı yerleri görebilirsiniz. Devam etmek için giriş yapın.',
      );
      expect(screen.getByTestId('auth-gate-login')).toHaveTextContent('Giriş yap');
      expect(screen.getByTestId('auth-gate-register')).toHaveTextContent('Kayıt hakkında bilgi');
      expect(screen.getByRole('button', { name: 'Şimdi değil' })).toBeInTheDocument();
      expect(screen.queryByText(/^Kayıt ol$/)).not.toBeInTheDocument();
    } finally {
      await withLocale('en');
    }
  });

  it('never substitutes fixtures when the public API is unavailable', async () => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 }),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });

    // One automatic retry (CL-F20) delays the error by about a second.
    expect(
      await screen.findByText('Parking data is temporarily unavailable.', undefined, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(facility.displayName)).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId('selected-municipal-facility-preview')).not.toBeInTheDocument();
    });
  });

  describe('failures (CL-F20)', () => {
    it('keeps the map, alerts on a failed query and retries it', async () => {
      let available = false;
      const calls = vi.fn();
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () => {
          calls();
          return available
            ? HttpResponse.json(discoveryResponse())
            : HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 });
        }),
      );
      const user = userEvent.setup();

      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });

      const alert = await screen.findByRole('alert', undefined, { timeout: 4000 });
      expect(alert).toHaveTextContent('Parking data is temporarily unavailable.');
      expect(calls).toHaveBeenCalledTimes(2); // the first request and one bounded automatic retry
      expect(screen.getByTestId('public-explore-map')).toBeInTheDocument();
      expect(screen.getByTestId('public-explore-destination-search')).toBeInTheDocument();
      expect(screen.queryByTestId('public-explore-empty')).not.toBeInTheDocument();

      available = true;
      await user.click(screen.getByRole('button', { name: 'Try again' }));

      expect(await screen.findByTestId('municipal-facility-marker')).toHaveTextContent(facility.displayName);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('keeps the alert and the focused Retry button while a retry runs and fails', async () => {
      const calls = vi.fn();
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () => {
          calls();
          return HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 });
        }),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const alert = await screen.findByRole('alert', undefined, { timeout: 4000 });
      const retry = within(alert).getByRole('button', { name: 'Try again' });

      await user.click(retry);
      await user.click(retry); // ignored while the retry runs

      expect(retry).toHaveFocus();
      expect(retry).toHaveAttribute('aria-busy', 'true');
      expect(retry).toHaveAttribute('aria-disabled', 'true');
      expect(retry).not.toBeDisabled();
      expect(screen.getByRole('alert')).toBe(alert);
      await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'), { timeout: 4000 });
      expect(calls).toHaveBeenCalledTimes(4); // two per attempt: the request and one automatic retry
      expect(retry).toBeInTheDocument();
      expect(retry).toHaveFocus();
      expect(screen.getByRole('alert')).toBe(alert);
      expect(screen.getByTestId('public-explore-retry-status')).toHaveTextContent(
        "Parking data still couldn't be loaded.",
      );
    });

    it.each([
      ['blames no connection when the server answers with an error', () => HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 }), "Our server can't answer right now. Try again in a moment."],
      ['blames no connection when a proxy answers for the server', () => new HttpResponse(null, { status: 502 }), "Our server can't answer right now. Try again in a moment."],
      ['asks to check the connection when no answer comes', () => HttpResponse.error(), "We couldn't load parking data. Check your connection and try again."],
    ])('%s, also while the retry runs', async (_case, answer, advice) => {
      let held = Promise.resolve();
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, async () => {
          await held;
          return answer();
        }),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const alert = await screen.findByRole('alert', undefined, { timeout: 4000 });
      expect(within(alert).getByRole('paragraph')).toHaveTextContent(new RegExp(`^${advice}$`));

      let release!: () => void;
      held = new Promise((resolve) => (release = resolve));
      const retry = within(alert).getByRole('button', { name: 'Try again' });
      await user.click(retry);
      expect(retry).toHaveAttribute('aria-busy', 'true');
      expect(within(alert).getByRole('paragraph')).toHaveTextContent(advice);
      release();
      await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'), { timeout: 4000 });
      expect(within(alert).getByRole('paragraph')).toHaveTextContent(advice);
    });

    it('says what fits the last failure when the next one is another', async () => {
      let answer = () => HttpResponse.error();
      server.use(http.get(`${API_BASE}/public/explore/facilities`, () => answer()));
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const alert = await screen.findByRole('alert', undefined, { timeout: 4000 });
      expect(alert).toHaveTextContent('Check your connection');

      answer = () => new HttpResponse(null, { status: 503 });
      await user.click(within(alert).getByRole('button', { name: 'Try again' }));

      await waitFor(() => expect(alert).toHaveTextContent("Our server can't answer right now."), { timeout: 4000 });
      expect(alert).not.toHaveTextContent('Check your connection');
    });

    it('moves focus to the results and announces them when a retry succeeds', async () => {
      let available = false;
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          available
            ? HttpResponse.json(discoveryResponse())
            : HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 }),
        ),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByRole('alert', undefined, { timeout: 4000 });
      available = true;

      await user.click(screen.getByRole('button', { name: 'Try again' }));

      const summary = await screen.findByTestId('public-explore-discovery-summary');
      await waitFor(() => expect(summary).toHaveFocus());
      expect(summary).toHaveTextContent('1 parking facility');
      expect(screen.getByTestId('public-explore-retry-status')).toHaveTextContent('Parking data loaded.');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('keeps the list of a failed map, and says the data may be old, when a refresh fails (WM-8)', async () => {
      let available = true;
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          available
            ? HttpResponse.json(discoveryResponse())
            : HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 }),
        ),
      );
      const user = userEvent.setup();
      const { runtime } = renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByTestId('municipal-facility-marker');
      await user.click(screen.getByTestId('fail-map-style'));
      expect(screen.getByRole('list')).toHaveTextContent(facility.displayName);

      available = false;
      await act(async () => {
        await runtime.queryClient.refetchQueries({ queryKey: ['public-explore'] });
      });

      const alert = await screen.findByTestId('public-explore-query-error');
      expect(alert).toHaveTextContent("Couldn't refresh the results. They may be out of date.");
      expect(alert).not.toHaveTextContent('temporarily unavailable');
      expect(screen.getByRole('list')).toHaveTextContent(facility.displayName);

      // The retry keeps its focus rules (CL-F20): the results take it once they are there.
      available = true;
      await user.click(within(alert).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.getByTestId('public-explore-list-fallback')).toHaveFocus());
      expect(screen.queryByTestId('public-explore-query-error')).not.toBeInTheDocument();
    });

    // Review R2-N2: a failed Retry must not leave a pending focus move for a later, unrelated load.
    it('does not move focus to the results when data loads for another reason after a failed Retry', async () => {
      let available = false;
      getCurrentPosition.mockImplementation((success: PositionCallback) => {
        success(grantedPosition(38.45, 27.2));
      });
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, ({ request }) => {
          if (!available) return HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 });
          const located = new URL(request.url).searchParams.get('lat') === '38.45';
          return HttpResponse.json(discoveryResponse(located ? { facilities: [farFacility] } : {}));
        }),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const alert = await screen.findByRole('alert', undefined, { timeout: 4000 });
      const retry = within(alert).getByRole('button', { name: 'Try again' });
      await user.click(retry);
      await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'), { timeout: 4000 });
      expect(retry).toHaveFocus();

      available = true;
      await user.click(screen.getByTestId('map-floating-locate'));

      expect(await screen.findByText(farFacility.displayName)).toBeInTheDocument();
      expect(screen.getByTestId('public-explore-discovery-summary')).not.toHaveFocus();
      expect(screen.getByTestId('public-explore-retry-status').textContent).toBe('');
    });

    // Review R2-N3: the success of a Retry is announced once, not again after every later load.
    it('announces loaded data only for the Retry that loaded it', async () => {
      let available = false;
      getCurrentPosition.mockImplementation((success: PositionCallback) => {
        success(grantedPosition(38.45, 27.2));
      });
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, ({ request }) => {
          if (!available) return HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 });
          const located = new URL(request.url).searchParams.get('lat') === '38.45';
          return HttpResponse.json(discoveryResponse(located ? { facilities: [farFacility] } : {}));
        }),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByRole('alert', undefined, { timeout: 4000 });
      available = true;
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      const status = screen.getByTestId('public-explore-retry-status');
      await waitFor(() => expect(status).toHaveTextContent('Parking data loaded.'));

      await user.click(screen.getByTestId('map-floating-locate'));

      expect(await screen.findByText(farFacility.displayName)).toBeInTheDocument();
      expect(status.textContent).toBe('');
    });

    it('says no parking was found, without a list, when the map fails and nothing is nearby', async () => {
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          HttpResponse.json(discoveryResponse({ facilities: [], municipalTotalInScope: 0 })),
        ),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByTestId('public-explore-empty');

      await user.click(screen.getByTestId('fail-map-style'));

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent("The map couldn't load.");
      expect(alert).toHaveTextContent('No municipal parking nearby.');
      expect(alert).not.toHaveTextContent('listed below');
      expect(screen.queryByRole('list')).not.toBeInTheDocument();
      expect(screen.queryByTestId('public-explore-empty')).not.toBeInTheDocument();
      expect(screen.getByRole('region', { name: "The map couldn't load." })).toBeInTheDocument();
    });

    it('alerts and lists the facilities when the map style never loads', async () => {
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByTestId('municipal-facility-marker');

      await user.click(screen.getByTestId('fail-map-style'));

      expect(screen.getByRole('alert')).toHaveTextContent("The map couldn't load.");
      const list = screen.getByRole('list');
      expect(list).toHaveTextContent(facility.displayName);
      // The dead map keeps no car park markers: they would take keyboard focus behind the list
      // (WCAG 2.4.11; Asana 1219147334320125). The list is the only way to the facilities.
      expect(screen.queryByTestId('municipal-facility-marker')).not.toBeInTheDocument();
      expect(mapRenders.at(-1)?.municipalFacilities).toEqual([]);
      await user.click(within(list).getByRole('button', { name: new RegExp(facility.displayName) }));
      expect(await screen.findByTestId('selected-municipal-facility-preview')).toBeInTheDocument();
    });

    it('still alerts on a map failure after an earlier query error recovered', async () => {
      let available = false;
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          available
            ? HttpResponse.json(discoveryResponse())
            : HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 }),
        ),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByRole('alert', undefined, { timeout: 4000 });
      available = true;
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      await screen.findByTestId('municipal-facility-marker');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      await user.click(screen.getByTestId('fail-map-style'));

      expect(screen.getByRole('alert')).toHaveTextContent("The map couldn't load.");
      expect(screen.getByRole('list')).toHaveTextContent(facility.displayName);
    });

    it('lists the occupancy with each car park (E2E-WB-29)', async () => {
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          HttpResponse.json(
            discoveryResponse({
              facilities: [facility, { ...farFacility, availabilityFreshness: 'STALE' }],
            }),
          ),
        ),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findAllByTestId('municipal-facility-marker');
      await user.click(screen.getByTestId('fail-map-style'));

      const [free, stale] = within(screen.getByRole('list')).getAllByRole('button');
      expect(free).toHaveAccessibleName('Konak Katli Otoparki 42 open / 100 spaces');
      expect(stale).toHaveAccessibleName('Alsancak Liman Otoparki Occupancy out of date');
    });

    it('calls a car park without a name municipal only when a municipality lists it (LK-26)', async () => {
      const nameless = { displayName: null, addressText: null, availabilityFreshness: 'STALE' };
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          HttpResponse.json(
            discoveryResponse({
              facilities: [
                { ...facility, ...nameless },
                { ...farFacility, ...nameless, sourceLabel: 'OpenStreetMap contributors / Geofabrik GmbH' },
              ],
            }),
          ),
        ),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findAllByTestId('municipal-facility-marker');
      await user.click(screen.getByTestId('fail-map-style'));

      const [municipal, osm] = within(screen.getByRole('list')).getAllByRole('button');
      expect(municipal).toHaveAccessibleName('Municipal parking facility Occupancy out of date');
      expect(osm).toHaveAccessibleName('Car park Occupancy out of date');
    });

    // A captive portal or a misrouted proxy answers 200 with something else.
    it.each([
      ['an object', () => HttpResponse.json({ unexpected: true })],
      ['a web page', () => HttpResponse.html('<html><body>Sign in to the Wi-Fi</body></html>')],
    ])('keeps the page and offers a retry when the answer is %s', async (_, answer) => {
      let wellFormed = false;
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          wellFormed ? HttpResponse.json(discoveryResponse()) : answer(),
        ),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });

      expect(await screen.findByRole('alert', undefined, { timeout: 4000 })).toHaveTextContent(
        'Parking data is temporarily unavailable.',
      );
      expect(screen.getByTestId('public-explore-map')).toBeInTheDocument();

      wellFormed = true;
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByTestId('municipal-facility-marker')).toBeInTheDocument();
    });

    it('takes the map back when its style loads after all (WMAP-11)', async () => {
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByTestId('municipal-facility-marker');
      await user.click(screen.getByTestId('fail-map-style'));
      expect(screen.getByRole('alert')).toHaveTextContent("The map couldn't load.");
      // The map's "load again" button goes among the page's own top controls, which would cover it.
      const target = mapRenders.at(-1)!.tileNoticeTarget;
      expect(target).toBeInstanceOf(HTMLElement);
      expect(mapRenders.at(-1)!.topOverlayRef?.current).toContainElement(target!);

      await user.click(screen.getByTestId('recover-map-style'));

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByTestId('public-explore-list-fallback')).not.toBeInTheDocument();
      expect(screen.getByTestId('municipal-facility-marker')).toHaveTextContent(facility.displayName);
    });

    it('gives the results the focus that went with the "load again" button, and takes no other', async () => {
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByTestId('municipal-facility-marker');
      const search = screen.getByRole('combobox', { name: 'Search destination' });

      await user.click(screen.getByTestId('fail-map-style'));
      search.focus();
      fireEvent.click(screen.getByTestId('recover-map-style'));
      expect(search).toHaveFocus();

      await user.click(screen.getByTestId('fail-map-style'));
      // The button left the page with the focus when it was pressed.
      (document.activeElement as HTMLElement).blur();
      fireEvent.click(screen.getByTestId('recover-map-style'));
      expect(screen.getByTestId('public-explore-discovery-summary')).toHaveFocus();
    });

    it('shows the failure copy in Turkish', async () => {
      await withLocale('tr');
      try {
        server.use(
          http.get(`${API_BASE}/public/explore/facilities`, () =>
            HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 }),
          ),
        );
        renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
        const alert = await screen.findByRole('alert', undefined, { timeout: 4000 });
        expect(alert).toHaveTextContent('Sunucumuz şu anda yanıt veremiyor. Biraz sonra yeniden deneyin.');
        expect(screen.getByRole('button', { name: 'Tekrar dene' })).toBeInTheDocument();
      } finally {
        await withLocale('en');
      }
    });
  });

  describe('when a refresh brings other car parks (WM-16)', () => {
    const at = (item: typeof facility) => ({ lat: item.latitude, lng: item.longitude });

    async function openAndRefresh(before: unknown[], after: unknown[], beforeRefresh?: () => Promise<void>) {
      let facilities = before;
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse({ facilities }))),
      );
      mapRenders.length = 0;
      const { runtime } = renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await waitFor(() => expect(screen.queryByTestId('public-explore-loading')).not.toBeInTheDocument());
      await beforeRefresh?.();
      const first = mapRenders.at(-1)!;
      facilities = after;
      await act(async () => {
        await runtime.queryClient.refetchQueries({ queryKey: ['public-explore'] });
      });
      await waitFor(() => expect(mapRenders.at(-1)!.municipalFacilities).toHaveLength(after.length));
      return { first, last: mapRenders.at(-1)! };
    }

    it('gives the phone its map buttons back when the selected car park is gone, and leaves the camera', async () => {
      const { first, last } = await openAndRefresh([facility], [farFacility], async () => {
        await userEvent.click(await screen.findByTestId('municipal-facility-marker'));
        expect(screen.getByTestId('selected-municipal-facility-preview')).toBeInTheDocument();
        expect(mapRenders.at(-1)!.showFloatingControls).toBe(false);
      });

      expect(screen.queryByTestId('selected-municipal-facility-preview')).not.toBeInTheDocument();
      expect(last.showFloatingControls).toBe(true);
      expect(first).toMatchObject({ frameEnabled: true, framePoints: [at(facility)] });
      expect(last).toMatchObject({ frameEnabled: true, framePoints: [at(facility)], frameRevision: first.frameRevision });
    });

    it('does not frame the first car park that only a refresh brings', async () => {
      const { first, last } = await openAndRefresh([], [facility]);

      expect(first.frameEnabled).toBe(false);
      expect(last.frameEnabled).toBe(false);
    });

    it('frames the first answer of the next search, not the points of the one before', async () => {
      const { last } = await openAndRefresh([facility], [facility, farFacility]);
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, async () => {
          await held;
          return HttpResponse.json(discoveryResponse({ facilities: [farFacility] }));
        }),
      );
      await userEvent.click(screen.getByTestId('user-drags-map'));
      await userEvent.click(await screen.findByTestId('public-explore-search-area'));
      await screen.findByTestId('public-explore-loading');
      expect(mapRenders.at(-1)!.frameEnabled).toBe(false);
      // Moved on while the answer is awaited: the frame is the page's move, so the offer goes.
      await userEvent.click(screen.getByTestId('user-drags-far'));
      expect(screen.getByTestId('public-explore-search-area')).toBeInTheDocument();

      answer();

      await waitFor(() => expect(mapRenders.at(-1)!.framePoints).toEqual([at(farFacility)]));
      expect(mapRenders.at(-1)!.frameEnabled).toBe(true);
      expect(mapRenders.at(-1)!.frameRevision).not.toBe(last.frameRevision);
      expect(screen.queryByTestId('public-explore-search-area')).not.toBeInTheDocument();
    });
  });

  describe('while the page stays open (WM-20)', () => {
    /** Serves each answer in turn, then repeats the last one; `hold` keeps the next one back. */
    function serveInTurn(...answers: Array<() => Response>) {
      const feed = { calls: 0, hold: null as Promise<void> | null };
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, async () => {
          const answer = answers[Math.min(feed.calls, answers.length - 1)];
          feed.calls += 1;
          await feed.hold;
          return answer();
        }),
      );
      return feed;
    }
    const list = (...facilities: unknown[]) => () => HttpResponse.json(discoveryResponse({ facilities }));
    const failure = () => HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 });

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('asks again after a minute, and shows the results before it until the answer is there', async () => {
      const feed = serveInTurn(list(facility), list(facility, farFacility));
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const summary = await screen.findByTestId('public-explore-discovery-summary');
      expect(summary).toHaveTextContent('1 parking facility');
      let answer: () => void = () => undefined;
      feed.hold = new Promise<void>((resolve) => {
        answer = resolve;
      });

      await act(() => vi.advanceTimersByTimeAsync(55_000));
      expect(feed.calls).toBe(1);
      await act(() => vi.advanceTimersByTimeAsync(6_000));
      await waitFor(() => expect(feed.calls).toBe(2));

      expect(screen.getByTestId('public-explore-discovery-summary')).toBe(summary);
      expect(summary).toHaveTextContent('1 parking facility');
      act(() => answer());
      await waitFor(() => expect(summary).toHaveTextContent('2 parking facilities'));
    });

    // The first request has to match the one that index.html sends early, and may take a stored answer.
    it('asks past the browser cache from the second time on (PF-4)', async () => {
      const asked: Array<string | null> = [];
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, ({ request }) => {
          asked.push(request.headers.get('Cache-Control'));
          return HttpResponse.json(discoveryResponse());
        }),
      );
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByTestId('public-explore-discovery-summary');

      await act(() => vi.advanceTimersByTimeAsync(61_000));

      await waitFor(() => expect(asked).toEqual([null, 'no-cache']));
    });

    it('does not say again that nothing is nearby', async () => {
      const feed = serveInTurn(list());
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const empty = await screen.findByTestId('public-explore-empty');
      let answer: () => void = () => undefined;
      feed.hold = new Promise<void>((resolve) => {
        answer = resolve;
      });

      await act(() => vi.advanceTimersByTimeAsync(61_000));
      await waitFor(() => expect(feed.calls).toBe(2));

      // The same element: a status that comes back is read out again.
      expect(screen.getByTestId('public-explore-empty')).toBe(empty);
      act(() => answer());
    });

    it('leaves the focus where the visitor has put it when the results come', async () => {
      const feed = serveInTurn(failure, failure, list(facility));
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByRole('button', { name: 'Try again' }, { timeout: 4000 });
      const search = screen.getByRole('combobox', { name: 'Search destination' });
      act(() => search.focus());

      await act(() => vi.advanceTimersByTimeAsync(61_000));

      expect(await screen.findByTestId('public-explore-discovery-summary')).toBeInTheDocument();
      expect(feed.calls).toBe(3);
      expect(search).toHaveFocus();
    });

    it('hands the focus of the Retry button to the results that came without it', async () => {
      // The first request and its automatic retry fail, and so do the two of the Retry button.
      const feed = serveInTurn(failure, failure, failure, failure, list(facility));
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 4000 });
      fireEvent.click(retry);
      retry.focus();
      await waitFor(() => expect(feed.calls).toBe(4), { timeout: 4000 });
      await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'));
      expect(retry).toHaveFocus();

      await act(() => vi.advanceTimersByTimeAsync(61_000));

      await waitFor(() => expect(screen.getByTestId('public-explore-discovery-summary')).toHaveFocus());
      expect(retry).not.toBeInTheDocument();
    });
  });

  describe('while the car parks load (E2E-WB-34)', () => {
    it('says so until the first answer arrives', async () => {
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, async () => {
          await held;
          return HttpResponse.json(discoveryResponse());
        }),
      );
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });

      const loading = await screen.findByTestId('public-explore-loading');
      expect(loading).toHaveTextContent('Loading parking facilities…');
      expect(loading).toHaveAttribute('role', 'status');
      expect(screen.queryByTestId('public-explore-empty')).not.toBeInTheDocument();

      act(() => answer());

      expect(await screen.findByTestId('public-explore-discovery-summary')).toBeInTheDocument();
      expect(screen.queryByTestId('public-explore-loading')).not.toBeInTheDocument();
    });

    it('leaves a failed search to its alert, also while the retry runs', async () => {
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 }),
        ),
      );
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      const alert = await screen.findByRole('alert', undefined, { timeout: 4000 });
      expect(screen.queryByTestId('public-explore-loading')).not.toBeInTheDocument();

      const retry = within(alert).getByRole('button', { name: 'Try again' });
      await user.click(retry);

      expect(retry).toHaveAttribute('aria-busy', 'true');
      expect(screen.queryByTestId('public-explore-loading')).not.toBeInTheDocument();
    });
  });

  describe('search this area (E2E-WB-33)', () => {
    async function renderExplore() {
      const listCalls: Record<string, string>[] = [];
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, ({ request }) => {
          const params = Object.fromEntries(new URL(request.url).searchParams.entries());
          listCalls.push(params);
          return HttpResponse.json(
            discoveryResponse(params.lat === '38.46' ? { facilities: [farFacility] } : {}),
          );
        }),
        http.get(`${API_BASE}/public/geocoding/search`, () =>
          HttpResponse.json({
            results: [
              {
                id: 'dest-1',
                displayName: 'Alsancak Garı, İzmir',
                primary: 'Alsancak Garı',
                secondary: 'Alsancak, İzmir',
                lat: 38.4437,
                lng: 27.1628,
              },
            ],
          }),
        ),
      );
      mapRenders.length = 0;
      const user = userEvent.setup();
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await screen.findByTestId('public-explore-discovery-summary');
      return { user, listCalls };
    }

    it('offers the area the user moved to and searches it only when asked', async () => {
      const { user, listCalls } = await renderExplore();
      expect(screen.queryByTestId('public-explore-search-area')).not.toBeInTheDocument();
      const zoom = mapRenders.at(-1)!.zoom;

      await user.click(screen.getByTestId('user-drags-map'));

      const button = screen.getByRole('button', { name: 'Search this area' });
      expect(listCalls).toHaveLength(1);

      await user.click(button);

      expect(await screen.findByRole('button', { name: farFacility.displayName })).toBeInTheDocument();
      expect(listCalls).toHaveLength(2);
      expect(listCalls[1]).toEqual({ lat: '38.46', lng: '27.22', radiusMeters: '5000', limit: '6' });
      expect(screen.queryByTestId('public-explore-search-area')).not.toBeInTheDocument();
      // The map stays where the user put it, at the zoom they chose.
      expect(mapRenders.at(-1)).toMatchObject({ center: { lat: 38.46, lng: 27.22 }, zoom });
    });

    it('offers nothing for the moves the page makes, nor for a nudge after them', async () => {
      const { user, listCalls } = await renderExplore();

      // Framing the car parks can settle well away from the searched centre.
      await user.click(screen.getByTestId('page-moves-map'));
      expect(screen.queryByTestId('public-explore-search-area')).not.toBeInTheDocument();
      await user.click(screen.getByTestId('user-nudges-map'));
      expect(screen.queryByTestId('public-explore-search-area')).not.toBeInTheDocument();
      expect(listCalls).toHaveLength(1);

      await user.click(screen.getByTestId('user-drags-map'));
      expect(screen.getByTestId('public-explore-search-area')).toBeInTheDocument();
      // Back where the page had put the map: nothing new to search.
      await user.click(screen.getByTestId('user-nudges-map'));
      expect(screen.queryByTestId('public-explore-search-area')).not.toBeInTheDocument();
    });

    it('keeps the offer when the answer awaited meanwhile is empty and moves nothing', async () => {
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, async () => {
          await held;
          return HttpResponse.json(discoveryResponse({ facilities: [], municipalHiddenCount: 0 }));
        }),
      );
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await userEvent.click(await screen.findByTestId('user-drags-map'));
      expect(screen.getByTestId('public-explore-search-area')).toBeInTheDocument();

      answer();

      expect(await screen.findByTestId('public-explore-empty')).toBeInTheDocument();
      expect(screen.getByTestId('public-explore-search-area')).toBeInTheDocument();
    });

    it('moves the keyboard to the results of the area', async () => {
      const { user } = await renderExplore();
      await user.click(screen.getByTestId('user-drags-map'));

      screen.getByRole('button', { name: 'Search this area' }).focus();
      await user.keyboard('{Enter}');

      await screen.findByRole('button', { name: farFacility.displayName });
      await waitFor(() => expect(screen.getByTestId('public-explore-discovery-summary')).toHaveFocus());
    });

    it('drops the searched place: the results are for the area now', async () => {
      const { user } = await renderExplore();
      const input = screen.getByRole('combobox', { name: 'Search destination' });
      await user.type(input, 'Alsancak');
      await screen.findByRole('option', { name: /Alsancak Garı/i });
      await user.keyboard('{ArrowDown}{Enter}');
      expect(await screen.findByTestId('destination-marker')).toBeInTheDocument();
      await screen.findByTestId('public-explore-discovery-summary');

      await user.click(screen.getByTestId('user-drags-map'));
      await user.click(screen.getByRole('button', { name: 'Search this area' }));

      expect(screen.queryByTestId('destination-marker')).not.toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Search destination' })).toHaveValue('');
    });

    it('keeps the area when text without a chosen place is deleted', async () => {
      const { user, listCalls } = await renderExplore();
      await user.click(screen.getByTestId('user-drags-map'));
      await user.click(screen.getByRole('button', { name: 'Search this area' }));
      await screen.findByRole('button', { name: farFacility.displayName });

      await user.type(screen.getByRole('combobox', { name: 'Search destination' }), 'a{Backspace}');

      expect(await screen.findByRole('button', { name: farFacility.displayName })).toBeInTheDocument();
      expect(mapRenders.at(-1)).toMatchObject({ center: { lat: 38.46, lng: 27.22 } });
      expect(listCalls).toHaveLength(2);
    });

    it('does not call an area empty while it waits for the connection', async () => {
      const { user, listCalls } = await renderExplore();
      try {
        act(() => onlineManager.setOnline(false));
        await user.click(screen.getByTestId('user-drags-map'));
        await user.click(screen.getByRole('button', { name: 'Search this area' }));

        expect(await screen.findByTestId('public-explore-loading')).toBeInTheDocument();
        expect(screen.queryByTestId('public-explore-empty')).not.toBeInTheDocument();
        expect(listCalls).toHaveLength(1);
      } finally {
        act(() => onlineManager.setOnline(true));
      }
      expect(await screen.findByRole('button', { name: farFacility.displayName })).toBeInTheDocument();
    });

    it('is not offered on a map that never loaded', async () => {
      const { user } = await renderExplore();
      await user.click(screen.getByTestId('user-drags-map'));
      await user.click(screen.getByTestId('fail-map-style'));
      expect(screen.queryByTestId('public-explore-search-area')).not.toBeInTheDocument();
    });
  });

  it.each([
    ['names the province the server sends with a place', { province: 'Mardin' }, 'Derik, Mardin'],
    ['reads as before while the server sends none', {}, 'Derik'],
  ])('%s', async (_name, extra, line) => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
      http.get(`${API_BASE}/public/geocoding/search`, () =>
        HttpResponse.json({
          results: [
            { id: 'p1', displayName: 'Cumhuriyet, Derik, Mardin', primary: 'Cumhuriyet', secondary: 'Derik', lat: 37.36, lng: 40.27, ...extra },
          ],
        }),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });

    await user.type(await screen.findByRole('combobox', { name: 'Search destination' }), 'Cumhuriyet');

    const option = await screen.findByRole('option', { name: /Cumhuriyet/ });
    expect(within(option).getByText(line)).toBeInTheDocument();
  });

  describe('the age of an answer from the browser cache (WMAP-21)', () => {
    async function previewOf(discovery: Record<string, unknown>, observedSecondsAgo: number) {
      const body = discoveryResponse(discovery);
      const observedAt = new Date(Date.now() - observedSecondsAgo * 1_000).toISOString();
      server.use(
        http.get(`${API_BASE}/public/explore/facilities`, () =>
          HttpResponse.json({
            ...body,
            facilities: body.facilities.map((item) => ({ ...item, dataUpdatedAt: observedAt })),
          }),
        ),
      );
      renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
      await userEvent.click(await screen.findByRole('button', { name: facility.displayName }));
      return screen.findByTestId('municipal-occupancy-status');
    }

    it('counts from when the server built it, not from when the cache handed it over', async () => {
      // Live and 240 s old when the server answered; the browser cache kept the answer for 100 s.
      const status = await previewOf(
        { generatedAt: new Date(Date.now() - 100_000).toISOString() },
        340,
      );
      expect(status).toHaveTextContent('Live occupancy (aging)');
    });

    it('counts from its arrival when the server does not say', async () => {
      const status = await previewOf({}, 340);
      expect(status).toHaveTextContent('Live occupancy');
      expect(status).not.toHaveTextContent('aging');
    });
  });

  it('shows destination search with certified public copy and does not call private search APIs', async () => {
    const geocodeCalls = vi.fn();
    const privateGeocode = vi.fn();
    const privatePlaces = vi.fn();
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse()),
      ),
      http.get(`${API_BASE}/public/geocoding/search`, ({ request }) => {
        geocodeCalls(Object.fromEntries(new URL(request.url).searchParams.entries()));
        return HttpResponse.json({
          results: [
            {
              id: 'dest-1',
              displayName: 'Alsancak Garı, İzmir',
              primary: 'Alsancak Garı',
              secondary: 'Alsancak, İzmir',
              lat: 38.455,
              lng: 27.15,
            },
          ],
        });
      }),
      http.get(`${API_BASE}/geocoding/search`, () => {
        privateGeocode();
        return HttpResponse.json({ results: [] });
      }),
      http.get(`${API_BASE}/places/recents/destinations`, () => {
        privatePlaces();
        return HttpResponse.json([]);
      }),
      http.get(`${API_BASE}/places/saved`, () => {
        privatePlaces();
        return HttpResponse.json([]);
      }),
      http.get(`${API_BASE}/places/favourites/destinations`, () => {
        privatePlaces();
        return HttpResponse.json([]);
      }),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    expect(await screen.findByTestId('public-explore-destination-search')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Where are you going?')).toBeInTheDocument();

    const input = screen.getByRole('combobox', { name: 'Search destination' });
    await userEvent.type(input, 'ab');
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(geocodeCalls).not.toHaveBeenCalled();

    await userEvent.type(input, 'c');
    await waitFor(() => expect(geocodeCalls).toHaveBeenCalled());
    expect(geocodeCalls.mock.calls[0]![0].q).toBe('abc');
    // Asks for the public endpoint's maximum (10) so nearby places and the ones left after
    // dropping repeats can fill the five listed suggestions (#811). Still one request per lookup.
    expect(geocodeCalls.mock.calls[0]![0].limit).toBe('10');
    // The map centre (the default, 38.4237, 27.1428), rounded to about 10 km, so the server
    // prefers places near it (#811).
    expect(geocodeCalls.mock.calls[0]![0].lat).toBe('38.4');
    expect(geocodeCalls.mock.calls[0]![0].lng).toBe('27.1');
    expect(privateGeocode).not.toHaveBeenCalled();
    expect(privatePlaces).not.toHaveBeenCalled();
    expect(screen.queryByTestId('auth-gate-dialog')).not.toBeInTheDocument();
  });

  it('prefers the area the user panned the map to (#811)', async () => {
    const geocodeCalls = vi.fn();
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () => HttpResponse.json(discoveryResponse())),
      http.get(`${API_BASE}/public/geocoding/search`, ({ request }) => {
        geocodeCalls(Object.fromEntries(new URL(request.url).searchParams.entries()));
        return HttpResponse.json({ results: [] });
      }),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    // The map opens over İzmir; the user pans it to Ankara.
    await userEvent.click(await screen.findByTestId('pan-map-to-ankara'));

    await userEvent.type(screen.getByRole('combobox', { name: 'Search destination' }), 'Kızılay');
    await waitFor(() => expect(geocodeCalls).toHaveBeenCalled());

    expect(geocodeCalls.mock.calls[0]![0].lat).toBe('39.9');
    expect(geocodeCalls.mock.calls[0]![0].lng).toBe('32.9');
  });

  it('hides discovery chrome while autocomplete is active and restores after select or clear', async () => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(
          discoveryResponse({
            facilities: [facility, farFacility],
            municipalHiddenCount: 4,
            communitySpotCountInScope: 9,
          }),
        ),
      ),
      http.get(`${API_BASE}/public/geocoding/search`, () =>
        HttpResponse.json({
          results: [
            {
              id: 'dest-alsancak',
              displayName: 'Alsancak Garı, İzmir',
              primary: 'Alsancak Garı',
              secondary: 'Alsancak, İzmir',
              lat: 38.455,
              lng: 27.15,
            },
          ],
        }),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    expect(await screen.findByTestId('public-explore-discovery-summary')).toBeInTheDocument();
    expect(screen.getByTestId('public-explore-contribute-cta')).toBeInTheDocument();
    expect(screen.getByTestId('public-explore-contribute-support')).toBeInTheDocument();
    expect(screen.getByTestId('community-aggregate-teaser')).toBeInTheDocument();

    const input = screen.getByRole('combobox', { name: 'Search destination' });
    await userEvent.type(input, 'Als');
    expect(await screen.findByRole('option', { name: /Alsancak Garı/i })).toBeInTheDocument();
    expect(screen.queryByTestId('public-explore-discovery-summary')).not.toBeInTheDocument();
    expect(screen.queryByTestId('public-explore-contribute-cta')).not.toBeInTheDocument();
    expect(screen.queryByTestId('community-aggregate-teaser')).not.toBeInTheDocument();

    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(await screen.findByTestId('destination-marker')).toHaveTextContent('Alsancak Garı');
    expect(await screen.findByTestId('public-explore-discovery-summary')).toBeInTheDocument();
    expect(screen.getByTestId('public-explore-contribute-cta')).toBeInTheDocument();

    await userEvent.clear(input);
    await userEvent.type(input, 'Als');
    expect(await screen.findByRole('option', { name: /Alsancak Garı/i })).toBeInTheDocument();
    expect(screen.queryByTestId('public-explore-discovery-summary')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('place-search-clear'));
    expect(await screen.findByTestId('public-explore-discovery-summary')).toBeInTheDocument();
    expect(screen.getByTestId('public-explore-contribute-cta')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Alsancak Garı/i })).not.toBeInTheDocument();
  });

  it('selects a destination, renders marker, rediscovers parking, and keeps distance absent without geolocation', async () => {
    const listCalls = vi.fn();
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, ({ request }) => {
        listCalls(Object.fromEntries(new URL(request.url).searchParams.entries()));
        return HttpResponse.json(
          discoveryResponse({
            facilities: [farFacility],
            municipalHiddenCount: 4,
            communitySpotCountInScope: 9,
          }),
        );
      }),
      http.get(`${API_BASE}/public/geocoding/search`, () =>
        HttpResponse.json({
          results: [
            {
              id: 'dest-alsancak',
              displayName: 'Alsancak Garı, İzmir',
              primary: 'Alsancak Garı',
              secondary: 'Alsancak, İzmir',
              lat: 38.455,
              lng: 27.15,
            },
          ],
        }),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByTestId('public-explore-map');
    const input = screen.getByRole('combobox', { name: 'Search destination' });
    await userEvent.click(input);
    await userEvent.type(input, 'Alsancak');
    expect(await screen.findByRole('option', { name: /Alsancak Garı/i })).toBeInTheDocument();
    await userEvent.keyboard('{ArrowDown}{Enter}');

    expect(await screen.findByTestId('destination-marker')).toHaveTextContent('Alsancak Garı');
    await waitFor(() => {
      expect(listCalls.mock.calls.some((call) => call[0].lat === '38.455')).toBe(true);
    });
    const destinationCall = listCalls.mock.calls.find((call) => call[0].lat === '38.455')![0];
    expect(destinationCall.lng).toBe('27.15');
    expect(Number(destinationCall.limit)).toBeLessThanOrEqual(6);
    expect(Number(destinationCall.radiusMeters)).toBeLessThanOrEqual(5000);

    expect(await screen.findByTestId('public-explore-discovery-summary')).toHaveTextContent(
      '+4 more',
    );
    expect(screen.getByTestId('community-aggregate-teaser')).toBeInTheDocument();
    expect(screen.getByTestId('community-spot-marker-count')).toHaveTextContent('0');

    await userEvent.click(await screen.findByRole('button', { name: farFacility.displayName }));
    expect(await screen.findByTestId('selected-municipal-facility-preview')).not.toHaveTextContent(
      /km|m\b/i,
    );
    expect(screen.queryByTestId('auth-gate-dialog')).not.toBeInTheDocument();
  });

  it('clears destination back to default origin and locate clears destination for user rediscovery', async () => {
    const listCalls = vi.fn();
    getCurrentPosition.mockImplementation((success: PositionCallback) => {
      success(grantedPosition(38.45, 27.2));
    });
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, ({ request }) => {
        listCalls(Object.fromEntries(new URL(request.url).searchParams.entries()));
        return HttpResponse.json(discoveryResponse());
      }),
      http.get(`${API_BASE}/public/geocoding/search`, () =>
        HttpResponse.json({
          results: [
            {
              id: 'dest-1',
              displayName: 'Forum Bornova',
              primary: 'Forum Bornova',
              secondary: 'Bornova, İzmir',
              lat: 38.46,
              lng: 27.22,
            },
          ],
        }),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByTestId('public-explore-map');
    const input = screen.getByRole('combobox', { name: 'Search destination' });
    await userEvent.click(input);
    await userEvent.type(input, 'Forum');
    expect(await screen.findByRole('option', { name: /Forum Bornova/i })).toBeInTheDocument();
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(await screen.findByTestId('destination-marker')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('place-search-clear'));
    await waitFor(() => {
      expect(screen.queryByTestId('destination-marker')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(listCalls.mock.calls.some((call) => call[0].lat === '38.4237')).toBe(true);
    });

    const inputAgain = screen.getByRole('combobox', { name: 'Search destination' });
    await userEvent.click(inputAgain);
    await userEvent.type(inputAgain, 'Forum');
    expect(await screen.findByRole('option', { name: /Forum Bornova/i })).toBeInTheDocument();
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(await screen.findByTestId('destination-marker')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('map-floating-locate'));
    await waitFor(() => expect(getCurrentPosition).toHaveBeenCalled());
    await waitFor(() => {
      expect(screen.queryByTestId('destination-marker')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(listCalls.mock.calls.some((call) => call[0].lat === '38.45')).toBe(true);
    });
  });

  it('keeps user-distance after geolocation when a destination is later selected', async () => {
    getCurrentPosition.mockImplementation((success: PositionCallback) => {
      success(grantedPosition(38.42, 27.14));
    });
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse({ facilities: [facility, farFacility] })),
      ),
      http.get(`${API_BASE}/public/geocoding/search`, () =>
        HttpResponse.json({
          results: [
            {
              id: 'dest-1',
              displayName: 'Alsancak',
              primary: 'Alsancak',
              secondary: 'İzmir',
              lat: 38.455,
              lng: 27.15,
            },
          ],
        }),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    await screen.findByTestId('public-explore-map');
    await userEvent.click(screen.getByTestId('map-floating-locate'));
    await waitFor(() => expect(getCurrentPosition).toHaveBeenCalled());

    const input = screen.getByRole('combobox', { name: 'Search destination' });
    await userEvent.click(input);
    await userEvent.type(input, 'Alsancak');
    expect(await screen.findByRole('option', { name: /Alsancak/i })).toBeInTheDocument();
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(await screen.findByTestId('destination-marker')).toBeInTheDocument();

    await userEvent.click(await screen.findByRole('button', { name: farFacility.displayName }));
    expect(await screen.findByTestId('selected-municipal-facility-preview')).toHaveTextContent(
      /m|km/i,
    );
  });

  it('renders hostile suggestion labels safely and handles 429 without auth', async () => {
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json(discoveryResponse()),
      ),
      http.get(`${API_BASE}/public/geocoding/search`, () =>
        HttpResponse.json({
          results: [
            {
              id: 'xss-1',
              displayName: '<script>alert(1)</script>',
              primary: '<img src=x onerror=alert(1)>',
              secondary: '"quoted" & <b>bold</b>',
              lat: 38.42,
              lng: 27.14,
            },
          ],
        }),
      ),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
    const input = await screen.findByRole('combobox', { name: 'Search destination' });
    await userEvent.type(input, 'Als');
    const option = await screen.findByRole('option');
    expect(option.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(option.querySelector('img')).toBeNull();
    expect(option.querySelector('script')).toBeNull();
    expect(screen.queryByTestId('auth-gate-dialog')).not.toBeInTheDocument();

    server.use(
      http.get(`${API_BASE}/public/geocoding/search`, () =>
        HttpResponse.json({ code: 'RATE_LIMITED', message: 'Too many requests' }, { status: 429 }),
      ),
    );
    await userEvent.clear(input);
    await userEvent.type(input, 'Konak');
    expect(await screen.findByText('Please wait a moment and try again.')).toBeInTheDocument();
    expect(screen.queryByText(/429|Nominatim|Rate limit/i)).not.toBeInTheDocument();
  });
});
