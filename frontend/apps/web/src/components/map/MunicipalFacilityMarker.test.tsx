import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MunicipalFacilityMarker } from './MunicipalFacilityMarker';
import { makeMunicipalFacility } from '@/test/municipalFixtures';
import { renderWithProviders } from '@/test/utils';

describe('MunicipalFacilityMarker', () => {
  it('renders a distinguishable municipal marker and selects on click', () => {
    const onSelect = vi.fn();
    const facility = makeMunicipalFacility({ id: 'fac-1', latitude: 38.4, longitude: 27.1 });

    renderWithProviders(
      <MunicipalFacilityMarker facility={facility} selected={false} onSelect={onSelect} />,
    );

    const marker = screen.getByTestId('municipal-facility-marker');
    expect(marker).toHaveAttribute('data-facility-id', 'fac-1');
    expect(marker).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(marker);
    expect(onSelect).toHaveBeenCalledWith('fac-1');
  });

  // As the card of the same car park says it (LK-26).
  it.each([
    ['a municipality', { contributingSourceKeys: ['osm-geofabrik-turkey', 'izmir-izum-otoparklar'] }, 'Municipal parking facility'],
    ['a municipality, by its label alone', { contributingSourceKeys: null, sourceLabel: 'İZELMAN roadside' }, 'Municipal parking facility'],
    ['OpenStreetMap alone', { contributingSourceKeys: ['osm-geofabrik-turkey'] }, 'Car park'],
  ])('names a car park known from %s', (_, source, kind) => {
    const { unmount } = renderWithProviders(
      <MunicipalFacilityMarker facility={makeMunicipalFacility(source)} selected={false} onSelect={() => undefined} />,
    );
    expect(screen.getByRole('button')).toHaveAccessibleName(`${kind}: Konak Otopark, Occupancy unknown`);
    if (kind === 'Car park') expect(screen.getByRole('button')).not.toHaveTextContent(/municipal/i);
    unmount();

    const nameless = { ...source, displayName: null, addressText: null };
    renderWithProviders(
      <MunicipalFacilityMarker facility={makeMunicipalFacility(nameless)} selected={false} onSelect={() => undefined} />,
    );
    expect(screen.getByRole('button')).toHaveAccessibleName(`${kind}: ${kind}, Occupancy unknown`);
  });

  it('marks selection state for accessibility', () => {
    renderWithProviders(
      <MunicipalFacilityMarker
        facility={makeMunicipalFacility()}
        selected
        onSelect={() => undefined}
      />,
    );
    expect(screen.getByTestId('municipal-facility-marker')).toHaveAttribute('aria-pressed', 'true');
  });

  it("lets the pointer through the selected marker's halo only when asked (fanned-out markers)", () => {
    const { rerender } = renderWithProviders(
      <MunicipalFacilityMarker facility={makeMunicipalFacility()} selected inertHalo onSelect={() => undefined} />,
    );
    expect(screen.getByTestId('municipal-facility-marker-halo')).toHaveClass('pointer-events-none');

    rerender(<MunicipalFacilityMarker facility={makeMunicipalFacility()} selected onSelect={() => undefined} />);
    expect(screen.getByTestId('municipal-facility-marker-halo')).not.toHaveClass('pointer-events-none');
  });
  it('stops styling a marker as live once its observation is older than the bound (#669)', () => {
    const observedAt = '2026-11-30T10:00:00Z';
    const facility = makeMunicipalFacility({
      availableSpaces: 45,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      lastUpdatedAt: observedAt,
      availabilityObservationTimestamp: observedAt,
    });
    renderWithProviders(
      <>
        <MunicipalFacilityMarker
          facility={{ ...facility, id: 'fresh' }}
          selected={false}
          onSelect={() => undefined}
          freshnessClock={{ nowMs: Date.parse(observedAt) + 60_000, receivedAtMs: Date.parse(observedAt) }}
        />
        <MunicipalFacilityMarker
          facility={{ ...facility, id: 'aged' }}
          selected={false}
          onSelect={() => undefined}
          freshnessClock={{
            nowMs: Date.parse(observedAt) + 16 * 60_000,
            receivedAtMs: Date.parse(observedAt),
          }}
        />
      </>,
    );
    const [fresh, aged] = screen.getAllByTestId('municipal-facility-marker');
    expect(fresh).toHaveAttribute('data-occupancy', 'live');
    expect(fresh).toHaveClass('ring-secondary/40');
    expect(aged).toHaveAttribute('data-occupancy', 'stale_live');
    expect(aged).not.toHaveClass('ring-secondary/40');
    expect(fresh).toHaveTextContent('45');
    // Out of date is a grey pin with a clock and no number, not a faded one: fading the whole pin
    // took its white letter below 4.5:1.
    expect(aged).not.toHaveTextContent('45');
    expect(aged.querySelector('[data-pin-tone="muted"]')).toBeInTheDocument();
    expect(fresh.querySelector('[data-pin-tone="muted"]')).not.toBeInTheDocument();
    expect(aged.className).not.toMatch(/opacity-/);
  });

  describe('occupancy on the pin (E2E-WB-29)', () => {
    const base = {
      displayName: 'Konak Otopark',
      capacityTotal: 200,
      availableSpaces: 57,
      freshness: 'LIVE' as const,
      availabilityFreshness: 'LIVE' as const,
    };
    function pin(overrides: Parameters<typeof makeMunicipalFacility>[0]) {
      renderWithProviders(
        <MunicipalFacilityMarker
          facility={makeMunicipalFacility({ ...base, ...overrides })}
          selected={false}
          onSelect={() => undefined}
        />,
      );
      return screen.getByTestId('municipal-facility-marker');
    }

    it.each([
      ['live', {}, '57', '57 open / 200 spaces'],
      ['full', { availableSpaces: 0 }, 'Full', 'Full · Capacity: 200'],
      ['ageing', { availabilityFreshness: 'AGING' as const }, '~57', '57 open / 200 spaces · Live occupancy (aging)'],
    ])('shows a %s reading and names it', (_, overrides, shown, named) => {
      const marker = pin(overrides);
      expect(within(marker).getByTestId('municipal-facility-marker-occupancy')).toHaveTextContent(shown);
      expect(marker).toHaveAccessibleName(`Car park: Konak Otopark, ${named}`);
    });

    it.each([
      ['out of date', { availabilityFreshness: 'STALE' as const }, 'Occupancy out of date'],
      ['unknown', { availabilityFreshness: 'UNAVAILABLE' as const }, 'Occupancy unknown'],
      ['invalid', { availabilityFreshness: 'INVALID' as const }, 'Occupancy unknown'],
    ])('shows no number for an %s one, and says so in its name', (_, overrides, named) => {
      const marker = pin(overrides);
      expect(marker).not.toHaveTextContent('57');
      expect(marker).toHaveAccessibleName(`Car park: Konak Otopark, ${named}`);
      expect(marker.className).not.toMatch(/opacity-/);
    });

    it('shows and says that a car park is closed (DQ-1)', () => {
      const marker = pin({ openState: 'CLOSED', availableSpaces: null, availabilityFreshness: 'UNAVAILABLE' });
      expect(marker).toHaveAccessibleName('Car park: Konak Otopark, Closed now');
      const sign = marker.querySelector<HTMLElement>('[data-pin-tone]')!;
      expect(sign.dataset.pinTone).toBe('muted');
      expect(sign).toHaveTextContent('block');
    });
  });
});
