import { fireEvent, screen } from '@testing-library/react';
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
    expect(aged).toHaveClass('opacity-75');
  });
});
