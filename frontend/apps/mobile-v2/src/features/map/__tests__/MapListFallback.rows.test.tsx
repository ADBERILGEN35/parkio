import type { MunicipalFacility, PublicSpot } from '@parkio/types';
import { screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { MapListFallback } from '../MapListFallback';

const ORIGIN = { lat: 38.4237, lng: 27.1428 };

function facility(overrides: Partial<MunicipalFacility> = {}): MunicipalFacility {
  return {
    id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
    displayName: 'Örnek Otopark',
    operatorName: null,
    facilityType: 'OFF_STREET',
    addressText: 'Örnek mahalle',
    latitude: ORIGIN.lat,
    longitude: ORIGIN.lng,
    capacityTotal: 120,
    availableSpaces: null,
    occupiedSpaces: null,
    freshness: 'UNAVAILABLE',
    attribution: 'OpenStreetMap contributors',
    sourceLabel: 'OpenStreetMap',
    lastUpdatedAt: '2026-08-05T12:00:00Z',
    contributingSourceKeys: ['osm-geofabrik-turkey'],
    selectedFieldProvenanceSummary: {},
    registryConfidenceOrReviewStatus: null,
    availabilitySource: null,
    availabilityFreshness: 'UNAVAILABLE',
    availabilityObservationTimestamp: null,
    ...overrides,
  };
}

function spot(overrides: Partial<PublicSpot> = {}): PublicSpot {
  const now = Date.now();
  return {
    id: '0b8f6c3a-0000-4000-8000-000000000001',
    mediaId: 'media-1',
    latitude: ORIGIN.lat,
    longitude: ORIGIN.lng,
    addressText: 'Örnek sokak',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    createdAt: new Date(now - 5 * 60_000).toISOString(),
    expiresAt: new Date(now + 12 * 60_000 + 10_000).toISOString(),
    updatedAt: new Date(now - 60_000).toISOString(),
    ...overrides,
  };
}

function renderList(props: {
  facilities?: MunicipalFacility[];
  spots?: PublicSpot[];
}) {
  return renderWithProviders(
    <MapListFallback
      facilities={props.facilities ?? []}
      freshnessClock={{ nowMs: Date.now(), receivedAtMs: Date.now() }}
      spots={props.spots ?? []}
      distanceFrom={ORIGIN}
      onOpenFacility={jest.fn()}
      onOpenSpot={jest.fn()}
      onRetryMap={jest.fn()}
      topInset={0}
      searched
      communityState="ready"
      municipalState="ready"
      onRetryLoad={jest.fn()}
    />,
  );
}

const rowLabels = () =>
  screen.getAllByRole('button').map((row) => String(row.props.accessibilityLabel ?? ''));

/** MMAP-21: the list stands in for the map, so its rows say what a pin and its sheet say. */
describe('MapListFallback rows', () => {
  it('gives a live facility its free-space count', () => {
    renderList({
      facilities: [
        facility({
          availableSpaces: 4,
          occupiedSpaces: 116,
          freshness: 'LIVE',
          availabilityFreshness: 'LIVE',
        }),
      ],
    });
    const expected = tr['map.municipal.spacesAvailable']
      .replace('{available}', '4')
      .replace('{capacity}', '120');
    expect(screen.getByText(new RegExp(expected))).toBeTruthy();
  });

  // With text at 200 % the end of the line, where the free places stand, was cut off.
  it('shows a row in full, however large the text', () => {
    renderList({ facilities: [facility()], spots: [spot()] });
    const lines = ['Örnek Otopark', 'Örnek sokak', /^0 m · /].flatMap((words) => screen.getAllByText(words));
    expect(lines.map((line) => line.props.numberOfLines)).toEqual([undefined, undefined, undefined, undefined]);
  });

  // MM-10
  it('calls a car park without a free place full, not live', () => {
    renderList({
      facilities: [facility({ availableSpaces: 0, occupiedSpaces: 120, freshness: 'LIVE', availabilityFreshness: 'LIVE' })],
    });
    expect(screen.getByText(/· Dolu ·/)).toBeTruthy();
    expect(screen.queryByText(/Canlı/)).toBeNull();
  });

  // DQ-1
  it('says that a car park is closed in place of who may park there', () => {
    renderList({
      facilities: [
        facility({ openState: 'CLOSED', accessClassification: 'PUBLIC', lastUpdatedAt: new Date().toISOString() }),
      ],
    });
    expect(rowLabels()).toContain('Örnek Otopark, 0 m · Şu anda kapalı');
  });

  it('gives no count for a facility without a current reading', () => {
    renderList({ facilities: [facility({ availableSpaces: 4, freshness: 'STALE', availabilityFreshness: 'STALE' })] });
    expect(screen.queryByText(/4 boş/)).toBeNull();
  });

  it('gives an open spot its time left, and a closed one none', () => {
    renderList({
      spots: [
        spot(),
        spot({ id: '0b8f6c3a-0000-4000-8000-000000000002', addressText: 'Kapalı sokak', status: 'EXPIRED' }),
      ],
    });
    expect(screen.getByText(new RegExp(tr['spot.remaining'].replace('{time}', '12 dk')))).toBeTruthy();
    expect(screen.getAllByText(/kaldı/)).toHaveLength(1);
  });

  it('names the doubt on a spot one driver reported', () => {
    renderList({ spots: [spot({ status: 'SUSPICIOUS', communityWarning: 'MAYBE_TAKEN' })] });
    expect(screen.getByText(new RegExp(tr['spot.warningShort.MAYBE_TAKEN']))).toBeTruthy();
    expect(screen.getByText(/kaldı/)).toBeTruthy();
  });

  it('orders the rows by the distance they show', () => {
    renderList({
      spots: [
        spot({ id: '0b8f6c3a-0000-4000-8000-0000000000f1', addressText: 'Uzak sokak', latitude: ORIGIN.lat + 0.01 }),
        spot({ id: '0b8f6c3a-0000-4000-8000-0000000000f2', addressText: 'Yakın sokak', latitude: ORIGIN.lat + 0.001 }),
      ],
      facilities: [
        facility({ id: '70db58f2-4cca-4010-9315-0000000000a1', displayName: 'Uzak Otopark', latitude: ORIGIN.lat + 0.02 }),
        facility({ id: '70db58f2-4cca-4010-9315-0000000000a2', displayName: 'Yakın Otopark', latitude: ORIGIN.lat + 0.002 }),
      ],
    });
    const titles = rowLabels()
      .map((label) => label.split(',')[0])
      .filter((title) => /Uzak|Yakın/.test(title));
    expect(titles).toEqual(['Yakın Otopark', 'Uzak Otopark', 'Yakın sokak', 'Uzak sokak']);
  });
});
