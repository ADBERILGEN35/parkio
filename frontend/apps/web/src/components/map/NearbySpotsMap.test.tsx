import type { PublicSpot } from '@parkio/types';
import { act, fireEvent, screen } from '@testing-library/react';
import { axe } from 'jest-axe';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeMunicipalFacility } from '@/test/municipalFixtures';
import { renderWithProviders, withLocale } from '@/test/utils';
import { NearbySpotsMap } from './NearbySpotsMap';

// The props each render passed to the stubbed map, for the attribution checks.
const mapProps = vi.hoisted(() => [] as Record<string, unknown>[]);
const trackProductEvent = vi.hoisted(() => vi.fn());
// The map instance the children get from useMap(): none, unless a test provides one.
const mapInstance = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

// MapLibre/WebGL cannot run in jsdom. Stub react-map-gl with lightweight DOM so
// the React-driven markers can be asserted without a real GL canvas.
vi.mock('react-map-gl/maplibre', () => ({
  __esModule: true,
  default: ({ children, ...props }: { children?: React.ReactNode } & Record<string, unknown>) => {
    mapProps.push(props);
    return <div data-testid="map">{children}</div>;
  },
  Marker: ({
    children,
    longitude,
    latitude,
  }: {
    children?: React.ReactNode;
    longitude: number;
    latitude: number;
  }) => (
    <div data-testid="marker" data-lng={longitude} data-lat={latitude}>
      {children}
    </div>
  ),
  useMap: () => ({ current: mapInstance.current }),
}));

vi.mock('@/services/productAnalytics', () => ({
  trackProductEvent,
}));

function makeSpot(
  overrides: Partial<PublicSpot> & Pick<PublicSpot, 'id' | 'latitude' | 'longitude'>,
): PublicSpot {
  return {
    mediaId: '0b8f6c3a-0000-0000-0000-000000000099',
    addressText: 'A Spot',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    expiresAt: '2026-06-11T12:00:00Z',
    createdAt: '2026-06-11T09:00:00Z',
    updatedAt: '2026-06-11T09:00:00Z',
    ...overrides,
  };
}

const spots: PublicSpot[] = [
  makeSpot({ id: 'spot-1', latitude: 41.11, longitude: 29.11, addressText: 'First Spot' }),
  makeSpot({ id: 'spot-2', latitude: 41.22, longitude: 29.22, addressText: 'Second Spot' }),
];

describe('NearbySpotsMap', () => {
  it('exposes the map as an accessible region with instructions and a live selection summary', async () => {
    const { container } = renderWithProviders(
      <NearbySpotsMap
        center={{ lat: 41, lng: 29 }}
        spots={spots}
        onPickCenter={() => undefined}
        ariaLabel="Interactive parking discovery map"
        ariaDescription="Use Tab to move to map markers."
        selectionSummary="Selected community spot: First Spot"
      />,
    );

    expect(
      screen.getByRole('region', { name: 'Interactive parking discovery map' }),
    ).toHaveAccessibleDescription('Use Tab to move to map markers. Selected community spot: First Spot');
    expect(screen.getByRole('status')).toHaveTextContent('Selected community spot: First Spot');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('gives MapLibre its own words in the interface language', async () => {
    await withLocale('tr');
    try {
      mapProps.length = 0;
      renderWithProviders(
        <NearbySpotsMap center={{ lat: 41, lng: 29 }} spots={spots} onPickCenter={() => undefined} />,
      );
      expect(mapProps.at(-1)?.locale).toEqual({
        'Map.Title': 'Harita',
        'Marker.Title': 'Harita işaretçisi',
        'AttributionControl.ToggleAttribution': 'Harita kaynaklarını göster veya gizle',
        'AttributionControl.MapFeedback': 'Bu haritayı iyileştir',
        'CooperativeGesturesHandler.MobileHelpText': 'Haritayı kaydırmak için iki parmağınızı kullanın',
        'CooperativeGesturesHandler.WindowsHelpText': 'Haritayı kaydırmak için iki parmağınızı kullanın',
        'CooperativeGesturesHandler.MacHelpText': 'Haritayı kaydırmak için iki parmağınızı kullanın',
      });
    } finally {
      await withLocale('en');
    }
  });

  it('keeps the map its own attribution control unless the credits have a target (#258 review B1)', () => {
    mapProps.length = 0;
    renderWithProviders(
      <NearbySpotsMap center={{ lat: 41, lng: 29 }} spots={spots} onPickCenter={() => undefined} />,
    );
    // No key at all: an explicit undefined would replace MapLibre's default control.
    expect(mapProps.at(-1)).not.toHaveProperty('attributionControl');

    mapProps.length = 0;
    renderWithProviders(
      <NearbySpotsMap
        center={{ lat: 41, lng: 29 }}
        spots={spots}
        onPickCenter={() => undefined}
        attributionTarget={document.createElement('div')}
      />,
    );
    expect(mapProps.at(-1)).toHaveProperty('attributionControl', false);
  });

  it('reports the centre of the visible map each time the view settles (#811)', () => {
    mapProps.length = 0;
    const onViewCenterChange = vi.fn();
    renderWithProviders(
      <NearbySpotsMap
        center={{ lat: 38.4237, lng: 27.1428 }}
        spots={spots}
        onPickCenter={() => undefined}
        onViewCenterChange={onViewCenterChange}
      />,
    );
    const { onMoveEnd } = mapProps.at(-1) as {
      onMoveEnd: (event: {
        viewState: { latitude: number; longitude: number; zoom: number };
        target: { getBounds: () => { getWest: () => number; getEast: () => number } };
        originalEvent?: Event;
      }) => void;
    };

    // The user pans from İzmir to Ankara; the map then shows a tenth of a degree of longitude.
    act(() =>
      onMoveEnd({
        viewState: { latitude: 39.9208, longitude: 32.8541, zoom: 13 },
        target: { getBounds: () => ({ getWest: () => 32.8041, getEast: () => 32.9041 }) },
        originalEvent: new MouseEvent('mouseup'),
      }),
    );

    expect(onViewCenterChange).toHaveBeenCalledWith({ lat: 39.9208, lng: 32.8541 }, expect.any(Number), true);
    // The width of the visible map in metres: 0.1° of longitude at Ankara's latitude.
    const viewWidthMeters = onViewCenterChange.mock.calls[0][1] as number;
    expect(viewWidthMeters).toBeGreaterThan(8_400);
    expect(viewWidthMeters).toBeLessThan(8_650);

    // WEBX-07 (WMAP-26): a double click or a double tap zooms the map with the browser event that
    // did it, so it is the user's move too.
    for (const originalEvent of [new MouseEvent('dblclick'), new Event('touchend')]) {
      act(() =>
        onMoveEnd({
          viewState: { latitude: 39.9208, longitude: 32.8541, zoom: 14 },
          target: { getBounds: () => ({ getWest: () => 32.8291, getEast: () => 32.8791 }) },
          originalEvent,
        }),
      );
      expect(onViewCenterChange).toHaveBeenLastCalledWith({ lat: 39.9208, lng: 32.8541 }, expect.any(Number), true);
    }

    // A move the page asked for, such as easing to a new centre, comes without a browser event.
    act(() =>
      onMoveEnd({
        viewState: { latitude: 38.4237, longitude: 27.1428, zoom: 13 },
        target: { getBounds: () => ({ getWest: () => 27.0928, getEast: () => 27.1928 }) },
      }),
    );
    expect(onViewCenterChange).toHaveBeenLastCalledWith({ lat: 38.4237, lng: 27.1428 }, expect.any(Number), false);
  });

  it('gives the ordinary longitude of a point tapped on a repeated world (WM-18)', () => {
    mapProps.length = 0;
    const onPickCenter = vi.fn();
    renderWithProviders(
      <NearbySpotsMap center={{ lat: 38.42, lng: 27.14 }} spots={spots} onPickCenter={onPickCenter} />,
    );
    const { onClick } = mapProps.at(-1) as { onClick: (event: { lngLat: { lat: number; lng: number } }) => void };

    act(() => onClick({ lngLat: { lat: 38.42, lng: 387.14 } }));

    expect(onPickCenter).toHaveBeenCalledTimes(1);
    expect(onPickCenter.mock.calls[0][0]).toBe(38.42);
    expect(onPickCenter.mock.calls[0][1]).toBeCloseTo(27.14, 6);
  });

  it('counts a zoom with the + and − buttons as the user moving the map (S4 of #1012)', () => {
    mapProps.length = 0;
    const onViewCenterChange = vi.fn();
    // As MapLibre does, the zoom ends with a moveend that carries the event data it was given.
    const settle = (_options: unknown, eventData?: { originalEvent?: Event }) => {
      const { onMoveEnd } = mapProps.at(-1) as {
        onMoveEnd: (event: Record<string, unknown>) => void;
      };
      onMoveEnd({
        viewState: { latitude: 38.4237, longitude: 27.1428, zoom: 14 },
        target: { getBounds: () => ({ getWest: () => 27.1178, getEast: () => 27.1678 }) },
        ...eventData,
      });
    };
    mapInstance.current = { zoomIn: vi.fn(settle), zoomOut: vi.fn(settle), getZoom: () => 13, easeTo: vi.fn() };
    try {
      renderWithProviders(
        <NearbySpotsMap
          center={{ lat: 38.4237, lng: 27.1428 }}
          spots={spots}
          onPickCenter={() => undefined}
          onViewCenterChange={onViewCenterChange}
          showFloatingControls
          onLocate={() => undefined}
        />,
      );

      for (const control of ['Zoom in', 'Zoom out']) {
        onViewCenterChange.mockClear();
        fireEvent.click(screen.getByRole('button', { name: control }));
        expect(onViewCenterChange).toHaveBeenCalledWith(
          { lat: 38.4237, lng: 27.1428 },
          expect.any(Number),
          true,
        );
      }
    } finally {
      mapInstance.current = null;
    }
  });

  it('moves the map for a repeated recentre request and for a result chosen in the list', () => {
    const easeTo = vi.fn();
    const flyTo = vi.fn();
    mapInstance.current = { easeTo, flyTo, getZoom: () => 12 };
    function Page() {
      const [request, setRequest] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setRequest((count) => count + 1)}>
            ask again
          </button>
          <NearbySpotsMap
            center={{ lat: 41, lng: 29 }}
            zoom={15}
            spots={spots}
            onPickCenter={() => undefined}
            recenterRequest={request}
            resultFocusRequest={request ? { latitude: 41.11, longitude: 29.11, token: request } : null}
          />
        </>
      );
    }
    try {
      renderWithProviders(<Page />);
      easeTo.mockClear();

      fireEvent.click(screen.getByRole('button', { name: 'ask again' }));

      expect(easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [29, 41], zoom: 15 }));
      expect(flyTo).toHaveBeenCalledWith(expect.objectContaining({ center: [29.11, 41.11] }));
    } finally {
      mapInstance.current = null;
    }
  });

  it('renders a marker for each spot plus the search-center indicator', () => {
    renderWithProviders(
      <NearbySpotsMap center={{ lat: 41, lng: 29 }} spots={spots} onPickCenter={() => undefined} />,
    );

    // 2 spots + 1 center indicator.
    expect(screen.getAllByTestId('marker')).toHaveLength(3);
  });

  it('reports the chosen spot id when a marker is clicked (controlled selection)', () => {
    const onSelectSpot = vi.fn();
    renderWithProviders(
      <NearbySpotsMap
        center={{ lat: 41, lng: 29 }}
        spots={spots}
        onPickCenter={() => undefined}
        onSelectSpot={onSelectSpot}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /first spot/i }));

    expect(onSelectSpot).toHaveBeenCalledWith('spot-1');
  });

  it('marks the controlled selected marker as active', () => {
    renderWithProviders(
      <NearbySpotsMap
        center={{ lat: 41, lng: 29 }}
        spots={spots}
        onPickCenter={() => undefined}
        selectedId="spot-1"
      />,
    );

    expect(screen.getByRole('button', { name: /first spot/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: /second spot/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('does not set the search center when a spot marker is clicked', () => {
    const onPickCenter = vi.fn();
    const onSelectSpot = vi.fn();
    renderWithProviders(
      <NearbySpotsMap
        center={{ lat: 41, lng: 29 }}
        spots={spots}
        onPickCenter={onPickCenter}
        onSelectSpot={onSelectSpot}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /second spot/i }));

    // Marker click selects the spot; it must not trigger the map's pick-center.
    expect(onPickCenter).not.toHaveBeenCalled();
    expect(onSelectSpot).toHaveBeenCalledWith('spot-2');
  });

  it('renders a dedicated parked-car marker distinct from spot markers', () => {
    const onSelectParkedCar = vi.fn();
    const onSelectSpot = vi.fn();
    renderWithProviders(
      <NearbySpotsMap
        center={{ lat: 41, lng: 29 }}
        spots={spots}
        onPickCenter={() => undefined}
        onSelectSpot={onSelectSpot}
        parkedCar={{ latitude: 38.42, longitude: 27.14 }}
        parkedCarSelected
        onSelectParkedCar={onSelectParkedCar}
      />,
    );

    // 2 spots + 1 center + 1 parked car
    expect(screen.getAllByTestId('marker')).toHaveLength(4);
    const parked = screen.getByTestId('parked-car-marker');
    expect(parked).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(parked);
    expect(onSelectParkedCar).toHaveBeenCalledOnce();
    expect(onSelectSpot).not.toHaveBeenCalled();
  });

  it('lets the numbers of the selected car park age by its own answer', () => {
    const observedAt = '2026-11-30T10:00:00Z';
    const observedMs = Date.parse(observedAt);
    const [facility, selected] = ['fac-a', 'fac-b'].map((id, index) =>
      makeMunicipalFacility({
        id,
        latitude: 38.4 + index / 100,
        availableSpaces: 45,
        freshness: 'LIVE',
        availabilityFreshness: 'LIVE',
        lastUpdatedAt: observedAt,
        availabilityObservationTimestamp: observedAt,
      }),
    );
    renderWithProviders(
      <NearbySpotsMap
        center={{ lat: 41, lng: 29 }}
        spots={[]}
        municipalFacilities={[facility!, selected!]}
        selectedMunicipalId={selected!.id}
        onPickCenter={() => {}}
        municipalFreshnessClock={{ nowMs: observedMs + 60_000, receivedAtMs: observedMs }}
        selectedMunicipalClock={{ nowMs: observedMs + 16 * 60_000, receivedAtMs: observedMs }}
      />,
    );

    expect(
      screen.getAllByTestId('municipal-facility-marker').map((marker) => marker.getAttribute('data-occupancy')),
    ).toEqual(['live', 'stale_live']);
  });

  it('renders municipal facility markers distinctly from community spots', () => {
    const onSelectMunicipal = vi.fn();
    const facilities = [
      makeMunicipalFacility({ id: 'fac-a', latitude: 38.4, longitude: 27.1, displayName: 'Lot A' }),
    ];

    renderWithProviders(
      <NearbySpotsMap
        center={{ lat: 41, lng: 29 }}
        spots={spots}
        municipalFacilities={facilities}
        onPickCenter={() => undefined}
        onSelectMunicipalFacility={onSelectMunicipal}
      />,
    );

    // 2 spots + 1 center + 1 municipal
    expect(screen.getAllByTestId('marker')).toHaveLength(4);
    expect(screen.getByTestId('municipal-facility-marker')).toBeInTheDocument();
    expect(screen.getAllByTestId('community-spot-marker')).toHaveLength(2);

    fireEvent.click(screen.getByTestId('municipal-facility-marker'));
    expect(onSelectMunicipal).toHaveBeenCalledWith('fac-a');
  });

  it('shows the community warning of a reported spot on its marker, in its name too (E2E-WB-16, C4)', async () => {
    const reported = [
      makeSpot({ id: 'taken', latitude: 41.11, longitude: 29.11, addressText: 'First Spot', communityWarning: 'MAYBE_TAKEN' }),
      makeSpot({ id: 'risky', latitude: 41.22, longitude: 29.22, addressText: null, communityWarning: 'REPORTED_RISKY' }),
      makeSpot({ id: 'newer', latitude: 41.33, longitude: 29.33, addressText: 'Third Spot', communityWarning: 'SOMETHING_NEWER' }),
      // The colour of the ring is all a sighted reader has of the age: the name says it (AY-9).
      makeSpot({
        id: 'clean',
        latitude: 41.44,
        longitude: 29.44,
        addressText: 'Fourth Spot',
        communityWarning: null,
        updatedAt: new Date().toISOString(),
      }),
    ];
    const { container } = renderWithProviders(
      <NearbySpotsMap center={{ lat: 41, lng: 29 }} spots={reported} onPickCenter={() => undefined} />,
    );

    const markers = screen.getAllByTestId('community-spot-marker');
    expect(markers.map((marker) => marker.getAttribute('aria-label'))).toEqual([
      'Community parking spot near First Spot, Active. May be taken. Freshness Stale',
      'Community parking spot, Active. Problem reported. Freshness Stale',
      'Community parking spot near Third Spot, Active. Freshness Stale',
      'Community parking spot near Fourth Spot, Active. Recently updated',
    ]);
    expect(markers.map((marker) => marker.dataset.communityWarning ?? null)).toEqual([
      'MAYBE_TAKEN',
      'REPORTED_RISKY',
      null,
      null,
    ]);
    const badges = screen.getAllByTestId('community-spot-marker-warning');
    expect(badges).toHaveLength(2);
    expect(badges[0]).toHaveAttribute('aria-hidden', 'true');
    expect(markers[0]).toContainElement(badges[0]);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('names the warning of a reported spot in Turkish', async () => {
    await withLocale('tr');
    try {
      renderWithProviders(
        <NearbySpotsMap
          center={{ lat: 41, lng: 29 }}
          spots={[makeSpot({ id: 'taken', latitude: 41.11, longitude: 29.11, addressText: 'Kordon', communityWarning: 'MAYBE_TAKEN' })]}
          onPickCenter={() => undefined}
        />,
      );
      expect(screen.getByTestId('community-spot-marker')).toHaveAttribute(
        'aria-label',
        'Kordon yakınında topluluk park yeri, Aktif. Dolu olabilir. Tazelik Eski',
      );
    } finally {
      await withLocale('en');
    }
  });

  describe('style failure (CL-F20 / N-11)', () => {
    type Handlers = {
      onError: (event: Record<string, unknown>) => void;
      onStyleData: () => void;
      onSourceData: () => void;
      onLoad: () => void;
    };

    function renderMap(onStyleUnavailable: () => void): Handlers {
      mapProps.length = 0;
      renderWithProviders(
        <NearbySpotsMap
          center={{ lat: 41, lng: 29 }}
          spots={[]}
          onPickCenter={() => undefined}
          onStyleUnavailable={onStyleUnavailable}
        />,
      );
      return mapProps.at(-1) as unknown as Handlers;
    }

    it('reports a style that never loaded, once', () => {
      const onStyleUnavailable = vi.fn();
      const map = renderMap(onStyleUnavailable);

      map.onError({ type: 'error', error: new Error('Failed to fetch') });
      map.onError({ type: 'error', error: new Error('Failed to fetch') });

      expect(onStyleUnavailable).toHaveBeenCalledOnce();
    });

    it('does not report isolated tile or source errors', () => {
      const onStyleUnavailable = vi.fn();
      const map = renderMap(onStyleUnavailable);

      map.onStyleData();
      map.onError({ type: 'error', error: new Error('tile'), sourceId: 'osm', tile: {} });
      map.onError({ type: 'error', error: new Error('source'), sourceId: 'osm' });

      expect(onStyleUnavailable).not.toHaveBeenCalled();
    });

    it('keeps markers and shows a recoverable notice for sustained tile errors after style load', () => {
      const onStyleUnavailable = vi.fn();
      mapProps.length = 0;
      renderWithProviders(
        <NearbySpotsMap
          center={{ lat: 41, lng: 29 }}
          spots={spots}
          onPickCenter={() => undefined}
          onStyleUnavailable={onStyleUnavailable}
        />,
      );
      const map = mapProps.at(-1) as unknown as Handlers;

      act(() => {
        map.onStyleData();
        map.onError({ type: 'error', error: new Error('tile'), sourceId: 'osm', tile: {} });
        map.onError({ type: 'error', error: new Error('tile'), sourceId: 'osm', tile: {} });
        map.onError({ type: 'error', error: new Error('tile'), sourceId: 'osm', tile: {} });
      });

      expect(onStyleUnavailable).not.toHaveBeenCalled();
      expect(screen.getByTestId('map-tile-degraded-notice')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /retry|tekrar dene/i })).toBeInTheDocument();
      // 2 spots + 1 center indicator remain while tiles are degraded.
      expect(screen.getAllByTestId('marker')).toHaveLength(3);
    });

    describe('"Retry" for failed tiles (WM-21)', () => {
      type Props = Handlers & {
        initialViewState: { longitude: number; latitude: number; zoom: number };
        onMoveStart?: () => void;
        onMoveEnd: (event: Record<string, unknown>) => void;
      };
      const last = () => mapProps.at(-1) as unknown as Props;
      const camera = { easeTo: vi.fn(), flyTo: vi.fn(), fitBounds: vi.fn() };
      const cameraMoves = () => Object.values(camera).flatMap((move) => move.mock.calls);

      const parkedCar = { latitude: 41.3, longitude: 29.3, token: 1 };
      const result = { latitude: 41.11, longitude: 29.11, token: 1 };
      const frame = { anchor: { lat: 41, lng: 29 }, points: [{ lat: 41.1, lng: 29.1 }], revision: 'first', enabled: true };
      let change: (props: Partial<React.ComponentProps<typeof NearbySpotsMap>>) => void;
      function Page() {
        const [props, setProps] = useState<Parameters<typeof change>[0]>({});
        change = setProps;
        return (
          <NearbySpotsMap
            center={{ lat: 41, lng: 29 }}
            zoom={15}
            recenterRequest={1}
            spots={spots}
            onPickCenter={() => undefined}
            parkedCarFocusRequest={parkedCar}
            resultFocusRequest={result}
            discoveryFrame={frame}
            {...props}
          />
        );
      }

      function moveTo(longitude: number, latitude: number, zoom: number) {
        act(() => {
          last().onMoveStart?.();
          last().onMoveEnd({
            viewState: { longitude, latitude, zoom },
            target: { getBounds: () => ({ getWest: () => longitude - 0.05, getEast: () => longitude + 0.05 }) },
            originalEvent: new MouseEvent('mouseup'),
          });
        });
      }

      function failTilesAndRetry() {
        const tileError = { type: 'error', error: new Error('tile'), sourceId: 'osm', tile: {} };
        act(() => {
          last().onStyleData();
          for (let count = 0; count < 3; count += 1) last().onError(tileError);
        });
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      }

      beforeEach(() => {
        vi.useFakeTimers();
        mapProps.length = 0;
        Object.values(camera).forEach((move) => move.mockReset());
        mapInstance.current = {
          ...camera,
          getZoom: () => 11,
          // With a height, as a real map has: a map without room is not framed.
          getContainer: () => Object.defineProperty(document.createElement('div'), 'clientHeight', { value: 736 }),
          on: () => undefined,
          off: () => undefined,
        };
      });
      afterEach(() => {
        vi.useRealTimers();
        mapInstance.current = null;
      });

      it('starts the new map where the user had moved to, and flies nowhere', () => {
        renderWithProviders(<Page />);
        act(() => vi.runAllTimers());
        expect(cameraMoves()).toHaveLength(4);
        moveTo(32.85, 39.92, 11);
        Object.values(camera).forEach((move) => move.mockClear());

        failTilesAndRetry();
        act(() => vi.runAllTimers());

        expect(last().initialViewState).toEqual({ longitude: 32.85, latitude: 39.92, zoom: 11 });
        expect(cameraMoves()).toEqual([]);

        // Once more, without another move in between.
        failTilesAndRetry();
        act(() => vi.runAllTimers());
        expect(last().initialViewState).toEqual({ longitude: 32.85, latitude: 39.92, zoom: 11 });
        expect(cameraMoves()).toEqual([]);
      });

      it.each([
        ['a new centre', { center: { lat: 38.42, lng: 27.14 } }, 'easeTo'],
        ['the same place asked for again', { recenterRequest: 2 }, 'easeTo'],
        ['the parked car', { parkedCarFocusRequest: { ...parkedCar, token: 2 } }, 'flyTo'],
        ['another result', { resultFocusRequest: { ...result, token: 2 } }, 'flyTo'],
        ['the frame of the next search', { discoveryFrame: { ...frame, revision: 'second' } }, 'fitBounds'],
      ] as const)('still goes to %s afterwards', (_, props, move) => {
        renderWithProviders(<Page />);
        moveTo(32.85, 39.92, 11);
        failTilesAndRetry();
        act(() => vi.runAllTimers());
        Object.values(camera).forEach((spy) => spy.mockClear());

        act(() => change(props));
        act(() => vi.runAllTimers());

        expect(cameraMoves()).toHaveLength(1);
        expect(camera[move]).toHaveBeenCalledTimes(1);
      });

      it('still frames results that were awaited when the button was pressed', () => {
        renderWithProviders(<Page />);
        act(() => change({ discoveryFrame: { ...frame, revision: 'second', enabled: false } }));
        moveTo(32.85, 39.92, 11);
        failTilesAndRetry();
        act(() => vi.runAllTimers());
        camera.fitBounds.mockClear();

        act(() => change({ discoveryFrame: { ...frame, revision: 'second', maxZoom: 12 } }));
        act(() => vi.runAllTimers());

        expect(camera.fitBounds).toHaveBeenCalledTimes(1);
        expect(camera.fitBounds.mock.calls[0]![1]).toMatchObject({ maxZoom: 12 });
      });

      it('goes on to the place the map was flying to when the button was pressed', () => {
        renderWithProviders(<Page />);
        moveTo(32.85, 39.92, 11);
        act(() => last().onMoveStart?.());
        Object.values(camera).forEach((move) => move.mockClear());

        failTilesAndRetry();

        expect(last().initialViewState).toEqual({ longitude: 29, latitude: 41, zoom: 15 });
        expect(camera.easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [29, 41] }));
      });
    });

    it('clears the tile degradation notice when source data recovers', () => {
      const onStyleUnavailable = vi.fn();
      const map = renderMap(onStyleUnavailable);

      act(() => {
        map.onStyleData();
        map.onError({ type: 'error', error: new Error('tile'), sourceId: 'osm', tile: {} });
        map.onError({ type: 'error', error: new Error('tile'), sourceId: 'osm', tile: {} });
        map.onError({ type: 'error', error: new Error('tile'), sourceId: 'osm', tile: {} });
      });
      expect(screen.getByTestId('map-tile-degraded-notice')).toBeInTheDocument();

      act(() => {
        map.onSourceData();
      });

      expect(onStyleUnavailable).not.toHaveBeenCalled();
      expect(screen.queryByTestId('map-tile-degraded-notice')).not.toBeInTheDocument();
    });

    it('does not take the map load event for recovery: failed tiles are what completes the load', () => {
      const map = renderMap(vi.fn());
      const tileError = { type: 'error', error: new Error('tile'), sourceId: 'osm', tile: {} };

      act(() => {
        map.onStyleData();
        map.onError(tileError);
        map.onError(tileError);
        // MapLibre counts a source whose tiles failed as loaded, so `load` arrives among the errors.
        map.onLoad();
        map.onError(tileError);
      });
      expect(screen.getByTestId('map-tile-degraded-notice')).toBeInTheDocument();

      act(() => {
        map.onLoad();
      });
      expect(screen.getByTestId('map-tile-degraded-notice')).toBeInTheDocument();
    });

    it('does not report non-tile errors after the style loaded', () => {
      const onStyleUnavailable = vi.fn();
      const map = renderMap(onStyleUnavailable);

      map.onStyleData();
      map.onError({ type: 'error', error: new Error('later') });

      expect(onStyleUnavailable).not.toHaveBeenCalled();
      expect(screen.queryByTestId('map-tile-degraded-notice')).not.toBeInTheDocument();
    });

    it('loads the map again on request after a style failure, and says when it is back', () => {
      const onStyleUnavailable = vi.fn();
      const onStyleRecovered = vi.fn();
      mapProps.length = 0;
      renderWithProviders(
        <NearbySpotsMap
          center={{ lat: 41, lng: 29 }}
          spots={spots}
          onPickCenter={() => undefined}
          onStyleUnavailable={onStyleUnavailable}
          onStyleRecovered={onStyleRecovered}
        />,
      );
      const styleError = { type: 'error', error: new Error('Failed to fetch') };
      act(() => (mapProps.at(-1) as unknown as Handlers).onError(styleError));
      expect(onStyleUnavailable).toHaveBeenCalledOnce();

      // The style fails again on the first retry: reported again, and the button comes back.
      fireEvent.click(screen.getByRole('button', { name: 'Load the map again' }));
      expect(screen.queryByRole('button', { name: 'Load the map again' })).not.toBeInTheDocument();
      act(() => (mapProps.at(-1) as unknown as Handlers).onError(styleError));
      expect(onStyleUnavailable).toHaveBeenCalledTimes(2);
      expect(onStyleRecovered).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Load the map again' }));
      act(() => (mapProps.at(-1) as unknown as Handlers).onStyleData());
      expect(onStyleRecovered).toHaveBeenCalledOnce();
      expect(screen.queryByRole('button', { name: 'Load the map again' })).not.toBeInTheDocument();
    });

    it('offers no retry to a page that cannot take the map back', () => {
      const map = renderMap(vi.fn());

      act(() => map.onError({ type: 'error', error: new Error('Failed to fetch') }));

      expect(screen.queryByRole('button', { name: 'Load the map again' })).not.toBeInTheDocument();
    });

    it('emits map_init_failed at most once per page view', () => {
      trackProductEvent.mockClear();
      const map = renderMap(vi.fn());

      map.onError({ type: 'error', error: new Error('Failed to fetch') });
      map.onError({ type: 'error', error: new Error('Failed to fetch') });
      map.onStyleData();
      map.onError({ type: 'error', error: new Error('tile'), sourceId: 'osm', tile: {} });

      expect(trackProductEvent.mock.calls.filter(([name]) => name === 'map_init_failed')).toHaveLength(1);
    });
  });
});
