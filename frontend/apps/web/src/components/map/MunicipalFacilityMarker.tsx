import type { MunicipalFreshnessClock, MunicipalOccupancyPresentationKind } from '@parkio/geo';
import type { MunicipalFacility } from '@parkio/types';
import { cn, Icon } from '@parkio/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { hasMunicipalSource } from '@/lib/carParkKind';
import { municipalOccupancyText, type MunicipalOccupancyText } from '@/lib/municipalOccupancyText';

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
    default:
      return '';
  }
}

type PinTone = 'live' | 'aging' | 'full' | 'muted' | 'static';

/** Solid fills: each carries white text at 4.5:1 or more, which a faded pin would not. */
const PIN_TONE_CLASS: Record<PinTone, string> = {
  live: 'bg-secondary text-on-secondary',
  aging: 'bg-tertiary text-on-tertiary',
  full: 'bg-error text-on-error',
  muted: 'bg-outline text-white',
  static: 'bg-secondary text-on-secondary',
};

function pinTone({ kind, closed, full }: MunicipalOccupancyText): PinTone {
  if (closed || kind === 'stale_live' || kind === 'invalid') return 'muted';
  // An ageing "full" is no longer certain, so it keeps the ageing colour.
  if (kind === 'live' && full) return 'full';
  return kind;
}

/**
 * Map pin for a municipal parking facility — visually distinct from community
 * spot markers (rounded square + garage glyph + secondary green, not circular "P").
 * It shows the free places only while their reading holds.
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
  const occupancy = municipalOccupancyText(facility, freshnessClock, t);
  const tone = pinTone(occupancy);
  const kind = t(
    hasMunicipalSource(facility) ? 'municipal.unnamedFacility' : 'assistant.titleFallback.offStreet',
  );
  const title = facility.displayName?.trim() || facility.addressText?.trim() || kind;
  const label = t('municipal.markerAria', { kind, name: title, occupancy: occupancy.text });

  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={selected}
      data-testid="municipal-facility-marker"
      data-facility-id={facility.id}
      data-occupancy={occupancy.kind}
      data-recommended={recommended ? 'true' : undefined}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(facility.id);
      }}
      className={cn(
        'group relative flex h-[min(2.5rem,40px)] w-[min(2.5rem,40px)] items-center justify-center rounded-xl border-2 border-white bg-surface-container-lowest shadow-lg transition-all duration-std focus:outline-none focus-visible:ring-4 focus-visible:ring-secondary/30 motion-safe:hover:-translate-y-0.5',
        selected && 'scale-110 shadow-xl ring-4 ring-secondary/25',
        recommended && !selected && 'ring-2 ring-tertiary/50',
        occupancyTone(occupancy.kind),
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
      <span
        aria-hidden
        data-pin-tone={tone}
        className={cn(
          'relative flex items-center justify-center rounded-md shadow-sm transition-transform duration-std group-hover:scale-105',
          occupancy.short === null ? 'h-[min(1.5rem,24px)] w-[min(1.5rem,24px)]' : 'h-[34px] w-[34px] flex-col gap-px',
          PIN_TONE_CLASS[tone],
        )}
      >
        <Icon
          name={occupancy.closed ? 'block' : occupancy.kind === 'stale_live' ? 'schedule' : 'local_parking'}
          className="text-[min(0.875rem,14px)] leading-none"
          filled
        />
        {occupancy.short === null ? null : (
          <span
            data-testid="municipal-facility-marker-occupancy"
            className="whitespace-nowrap text-[min(0.6875rem,11px)] font-bold leading-none tabular-nums"
          >
            {occupancy.short}
          </span>
        )}
      </span>
    </button>
  );
});
