import type { PublicSpot } from '@parkio/types';
import { fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeMunicipalFacility } from '@/test/municipalFixtures';
import { renderWithProviders } from '@/test/utils';
import { NearbySpotsMap } from './NearbySpotsMap';

/**
 * WMAP-16: the map page renders often (a clock tick, a typed letter, a query update) and passes new
 * select functions each time. The community and municipal markers are memoised: they must not render
 * again for that, only when their own spot, selection or highlight changes. Each marker reads its
 * freshness (community, from its own update time) or occupancy kind (municipal) once per render, so
 * those calls say which markers rendered.
 */
const rendered = vi.hoisted(() => ({ spots: [] as string[], facilities: [] as unknown[] }));

vi.mock('@parkio/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@parkio/ui')>();
  return {
    ...actual,
    getTrustFreshnessVisual: (...args: Parameters<typeof actual.getTrustFreshnessVisual>) => {
      rendered.spots.push(String(args[0]));
      return actual.getTrustFreshnessVisual(...args);
    },
  };
});

vi.mock('@parkio/geo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@parkio/geo')>();
  return {
    ...actual,
    municipalOccupancyPresentationKind: (...args: Parameters<typeof actual.municipalOccupancyPresentationKind>) => {
      rendered.facilities.push(args[0]);
      return actual.municipalOccupancyPresentationKind(...args);
    },
  };
});

vi.mock('react-map-gl/maplibre', () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <div data-testid="map">{children}</div>,
  Marker: ({ children }: { children?: React.ReactNode }) => <div data-testid="marker">{children}</div>,
  useMap: () => ({ current: null }),
}));

/** Each spot's update time names it in `rendered.spots`. */
function makeSpot(id: string, addressText: string, latitude: number, updatedAt: string): PublicSpot {
  return {
    id,
    mediaId: `media-${id}`,
    latitude,
    longitude: 29.1,
    addressText,
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    expiresAt: '2999-01-01T00:00:00Z',
    createdAt: '2026-06-11T09:00:00Z',
    updatedAt,
  };
}

const spots = [
  makeSpot('spot-1', 'First Spot', 41.1, '2026-06-11T09:00:01Z'),
  makeSpot('spot-2', 'Second Spot', 41.2, '2026-06-11T09:00:02Z'),
  makeSpot('spot-3', 'Third Spot', 41.3, '2026-06-11T09:00:03Z'),
];
const spotByUpdate = new Map(spots.map((spot) => [spot.updatedAt, spot.id]));

/** The spots and facilities whose markers rendered since the last call. */
function takeRendered() {
  const result = {
    spots: [...new Set(rendered.spots.map((updatedAt) => spotByUpdate.get(updatedAt)))].sort(),
    facilities: [...new Set(rendered.facilities.map((facility) => facilities.find((f) => f === facility)?.id))].sort(),
  };
  rendered.spots.length = 0;
  rendered.facilities.length = 0;
  return result;
}
const facilities = [
  makeMunicipalFacility({ id: 'fac-1', displayName: 'Lot One', latitude: 41.05, longitude: 29.05 }),
  makeMunicipalFacility({ id: 'fac-2', displayName: 'Lot Two', latitude: 41.06, longitude: 29.06 }),
];

/** Renders the map as the page does: new select functions on every render of its own. */
function Page({ onSpot, onFacility }: { onSpot: (id: string | null, tick: number) => void; onFacility: (id: string | null, tick: number) => void }) {
  const [tick, setTick] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  return (
    <>
      <button type="button" onClick={() => setTick((value) => value + 1)}>
        Tick
      </button>
      <button type="button" onClick={() => setSelectedId('spot-2')}>
        Select second
      </button>
      <NearbySpotsMap
        center={{ lat: 41, lng: 29 }}
        spots={spots}
        municipalFacilities={facilities}
        onPickCenter={() => undefined}
        selectedId={selectedId}
        onSelectSpot={(id) => onSpot(id, tick)}
        onSelectMunicipalFacility={(id) => onFacility(id, tick)}
      />
    </>
  );
}

describe('NearbySpotsMap marker memoisation (WMAP-16)', () => {
  beforeEach(() => {
    rendered.spots.length = 0;
    rendered.facilities.length = 0;
  });

  it('renders no marker again when the page renders with new select functions', () => {
    renderWithProviders(<Page onSpot={() => undefined} onFacility={() => undefined} />);
    expect(takeRendered()).toEqual({ spots: ['spot-1', 'spot-2', 'spot-3'], facilities: ['fac-1', 'fac-2'] });

    fireEvent.click(screen.getByRole('button', { name: 'Tick' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tick' }));

    expect(takeRendered()).toEqual({ spots: [], facilities: [] });
  });

  it('renders only the marker whose selection changed', () => {
    renderWithProviders(<Page onSpot={() => undefined} onFacility={() => undefined} />);
    takeRendered();

    fireEvent.click(screen.getByRole('button', { name: 'Select second' }));

    expect(takeRendered()).toEqual({ spots: ['spot-2'], facilities: [] });
  });

  it('calls the select function of the latest render', () => {
    const onSpot = vi.fn();
    const onFacility = vi.fn();
    renderWithProviders(<Page onSpot={onSpot} onFacility={onFacility} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tick' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tick' }));

    fireEvent.click(screen.getByRole('button', { name: /near Third Spot/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Municipal parking facility: Lot Two, Occupancy unknown' }));

    expect(onSpot).toHaveBeenCalledWith('spot-3', 2);
    expect(onFacility).toHaveBeenCalledWith('fac-2', 2);
  });
});
