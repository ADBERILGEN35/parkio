import {
  municipalOccupancyPresentationKind,
  type MunicipalFreshnessClock,
  type MunicipalOccupancyPresentationKind,
} from '@parkio/geo';
import type { MunicipalFacility } from '@parkio/types';
import { cn, Icon } from '@parkio/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

export interface MunicipalFacilityMarkerProps {
  facility: MunicipalFacility;
  selected: boolean;
  /** Highlight when this facility appears in assistant recommendations. */
  recommended?: boolean;
  onSelect: (id: string) => void;
  /**
   * The selected marker's pulsing halo lets the pointer through, so a fanned-out neighbour that the halo
   * reaches stays clickable (Public Explore, Asana 1219147334320125).
   */
  inertHalo?: boolean;
  /** Page clock and receive time (#669): an aged live reading loses the live ring. */
  freshnessClock?: MunicipalFreshnessClock;
}

function occupancyTone(kind: MunicipalOccupancyPresentationKind): string {
  switch (kind) {
    case 'live':
      return 'ring-secondary/40';
    case 'aging':
      return 'ring-tertiary/40';
    case 'stale_live':
    case 'invalid':
      return 'opacity-75';
    default:
      return '';
  }
}

/**
 * Map pin for a municipal parking facility — visually distinct from community
 * spot markers (rounded square + garage glyph + secondary green, not circular "P").
 */
export const MunicipalFacilityMarker = memo(function MunicipalFacilityMarker({
  facility,
  selected,
  recommended = false,
  onSelect,
  inertHalo = false,
  freshnessClock,
}: MunicipalFacilityMarkerProps) {
  const { t } = useTranslation('map');
  const occupancyKind = municipalOccupancyPresentationKind(facility, freshnessClock);
  const title =
    facility.displayName?.trim() ||
    facility.addressText?.trim() ||
    t('municipal.unnamedFacility');
  const label = t('municipal.markerAria', { name: title });

  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={selected}
      data-testid="municipal-facility-marker"
      data-facility-id={facility.id}
      data-occupancy={occupancyKind}
      data-recommended={recommended ? 'true' : undefined}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(facility.id);
      }}
      className={cn(
        'group relative flex h-10 w-10 items-center justify-center rounded-xl border-2 border-white bg-surface-container-lowest shadow-lg transition-all duration-std focus:outline-none focus-visible:ring-4 focus-visible:ring-secondary/30 motion-safe:hover:-translate-y-0.5',
        selected && 'scale-110 shadow-xl ring-4 ring-secondary/25',
        recommended && !selected && 'ring-2 ring-tertiary/50',
        occupancyTone(occupancyKind),
      )}
    >
      {selected ? (
        <span
          data-testid="municipal-facility-marker-halo"
          className={cn(
            'absolute inset-0 rounded-xl bg-secondary opacity-30 motion-safe:animate-ping',
            inertHalo && 'pointer-events-none',
          )}
        />
      ) : null}
      <span className="relative flex h-6 w-6 items-center justify-center rounded-md bg-secondary text-on-secondary shadow-sm transition-transform duration-std group-hover:scale-105">
        <Icon name="local_parking" className="text-[14px] leading-none" filled />
      </span>
      <span className="sr-only">{t('municipal.inventoryLabel')}</span>
    </button>
  );
});
