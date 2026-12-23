import type { PublicSpot } from '@parkio/types';
import { tr } from '@/i18n/translations';
import { toMapSpotMarkers } from '@/features/map/spotMarkers';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SpotCard } from '../SpotCard';
import { isOpenSpot, spotCommunityWarning } from '../statusVisuals';

function makeSpot(overrides: Partial<PublicSpot> = {}): PublicSpot {
  const now = Date.now();
  return {
    id: 'spot-1',
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: 'Örnek sokak',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'SUSPICIOUS',
    createdAt: new Date(now - 3 * 60_000).toISOString(),
    expiresAt: new Date(now + 20 * 60_000).toISOString(),
    updatedAt: new Date(now - 60_000).toISOString(),
    ...overrides,
  };
}

const t = (key: string) => tr[key as keyof typeof tr];

/** One driver's negative report keeps a spot listed with a warning (D-B1, C4). */
describe('community warning on a listed spot', () => {
  it('reads the two warnings the server sends and ignores anything else', () => {
    expect(spotCommunityWarning(makeSpot({ communityWarning: 'MAYBE_TAKEN' }))).toBe('MAYBE_TAKEN');
    expect(spotCommunityWarning(makeSpot({ communityWarning: 'REPORTED_RISKY' }))).toBe(
      'REPORTED_RISKY',
    );
    expect(spotCommunityWarning(makeSpot({ communityWarning: 'SOMETHING_NEW' }))).toBeNull();
    expect(spotCommunityWarning(makeSpot({ communityWarning: null }))).toBeNull();
    expect(spotCommunityWarning(makeSpot())).toBeNull();
  });

  it('keeps a suspicious spot with a warning open, and one without (older server) closed', () => {
    expect(isOpenSpot(makeSpot({ communityWarning: 'MAYBE_TAKEN' }))).toBe(true);
    expect(isOpenSpot(makeSpot())).toBe(false);
    expect(isOpenSpot(makeSpot({ status: 'VERIFIED' }))).toBe(true);
    expect(isOpenSpot(makeSpot({ status: 'FILLED', communityWarning: 'MAYBE_TAKEN' }))).toBe(false);
  });

  it('shows the warning and the countdown on the card', () => {
    const { getByTestId, getByText } = renderWithProviders(
      <SpotCard spot={makeSpot({ communityWarning: 'MAYBE_TAKEN' })} photoUri={null} />,
    );
    expect(getByTestId('spot-card-warning')).toBeTruthy();
    getByText(tr['spot.warning.MAYBE_TAKEN']);
    getByText(/^\d{2}:\d{2}$/);
  });

  // Review N7: the pressable card hides its rows from a screen reader, so the label names the doubt.
  it('names the warning in the label of a card that opens the spot', () => {
    const { getByLabelText } = renderWithProviders(
      <SpotCard spot={makeSpot({ communityWarning: 'REPORTED_RISKY' })} photoUri={null} onPress={jest.fn()} />,
    );
    expect(
      getByLabelText(tr['spot.warning.REPORTED_RISKY'], { exact: false }).props.accessibilityLabel,
    ).toMatch(/^Örnek sokak, /);
  });

  it('keeps the card without a warning when the server sends none', () => {
    const { queryByTestId } = renderWithProviders(<SpotCard spot={makeSpot()} photoUri={null} />);
    expect(queryByTestId('spot-card-warning')).toBeNull();
  });

  it('gives the map pin a running ring, the warning glyph and the doubt in its label', () => {
    const [warned, plain, old] = toMapSpotMarkers(
      [
        makeSpot({ id: 'a', communityWarning: 'REPORTED_RISKY' }),
        makeSpot({ id: 'b', status: 'ACTIVE', addressText: ' ' }),
        makeSpot({ id: 'c' }),
      ],
      t,
    );
    expect(warned).toMatchObject({ id: 'a', live: true, warning: true });
    expect(warned.accessibilityLabel).toBe(
      `${tr['map.community.markerA11y']}, Örnek sokak, ${tr['spot.warningShort.REPORTED_RISKY']}`,
    );
    expect(plain).toMatchObject({ id: 'b', live: true, warning: false });
    expect(plain.accessibilityLabel).toBe(tr['map.community.markerA11y']);
    // A suspicious spot without a warning keeps today's muted pin.
    expect(old).toMatchObject({ id: 'c', live: false, warning: true });
  });
});
