import type { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import type { MunicipalOccupancyPresentationKind } from '@parkio/geo';
import type { TranslationKey } from '@/i18n/translations';
import type { MunicipalFacilityPresentation } from './presentMunicipalFacility';

/** How a car park is named in the list, on its card, its page and its pin. */
export type MunicipalOccupancyState =
  | MunicipalOccupancyPresentationKind
  | 'full'
  | 'full_aging'
  | 'closed'
  /** Closed too, said of the places along a street: "kapalı" would be the street itself. */
  | 'out_of_service';

/**
 * A closed car park, and a reading that still holds and says there is no free place ("Dolu", as on the web, not
 * "Canlı"), are no kinds of occupancy, but what a driver has to read first.
 */
export function municipalOccupancyState(
  reading: Pick<MunicipalFacilityPresentation, 'occupancyKind' | 'availableSpaces'> &
    Partial<Pick<MunicipalFacilityPresentation, 'closedNow' | 'facilityType'>>,
): MunicipalOccupancyState {
  if (reading.closedNow) return reading.facilityType === 'ON_STREET' ? 'out_of_service' : 'closed';
  if (reading.availableSpaces === 0) {
    if (reading.occupancyKind === 'live') return 'full';
    if (reading.occupancyKind === 'aging') return 'full_aging';
  }
  return reading.occupancyKind;
}

export const OCCUPANCY_STATE_KEYS = {
  live: 'map.municipal.occupancy.live',
  aging: 'map.municipal.occupancy.aging',
  full: 'map.municipal.occupancy.full',
  full_aging: 'map.municipal.occupancy.fullAging',
  stale_live: 'map.municipal.occupancy.staleLive',
  static: 'map.municipal.occupancy.static',
  invalid: 'map.municipal.occupancy.invalid',
  closed: 'map.municipal.occupancy.closed',
  out_of_service: 'map.municipal.occupancy.outOfService',
} as const satisfies Record<MunicipalOccupancyState, TranslationKey>;

export function municipalOccupancyLabels(
  t: (key: TranslationKey) => string,
): Record<MunicipalOccupancyState, string> {
  return {
    live: t(OCCUPANCY_STATE_KEYS.live),
    aging: t(OCCUPANCY_STATE_KEYS.aging),
    full: t(OCCUPANCY_STATE_KEYS.full),
    full_aging: t(OCCUPANCY_STATE_KEYS.full_aging),
    stale_live: t(OCCUPANCY_STATE_KEYS.stale_live),
    static: t(OCCUPANCY_STATE_KEYS.static),
    invalid: t(OCCUPANCY_STATE_KEYS.invalid),
    closed: t(OCCUPANCY_STATE_KEYS.closed),
    out_of_service: t(OCCUPANCY_STATE_KEYS.out_of_service),
  };
}

/** The sentence that stands where no free places are shown; "closed" says enough by itself. */
export const AVAILABILITY_SENTENCE_KEYS: Partial<Record<MunicipalOccupancyState, TranslationKey>> = {
  stale_live: 'map.municipal.availabilityStaleLive',
  static: 'map.municipal.availabilityStatic',
  invalid: 'map.municipal.availabilityInvalid',
};

export const OCCUPANCY_STATE_ICONS: Record<
  MunicipalOccupancyState,
  ComponentProps<typeof MaterialCommunityIcons>['name']
> = {
  live: 'broadcast',
  aging: 'broadcast',
  full: 'car-off',
  full_aging: 'car-off',
  stale_live: 'timer-sand',
  static: 'information-outline',
  invalid: 'alert-circle-outline',
  closed: 'cancel',
  out_of_service: 'cancel',
};
