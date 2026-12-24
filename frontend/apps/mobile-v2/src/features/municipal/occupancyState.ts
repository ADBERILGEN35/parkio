import type { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import type { MunicipalOccupancyPresentationKind } from '@parkio/geo';
import type { TranslationKey } from '@/i18n/translations';

/** How a car park is named in the list, on its card, its page and its pin. */
export type MunicipalOccupancyState = MunicipalOccupancyPresentationKind | 'full' | 'full_aging';

/** A reading that still holds and says there is no free place: "Dolu", as on the web, not "Canlı". */
export function municipalOccupancyState(reading: {
  occupancyKind: MunicipalOccupancyPresentationKind;
  availableSpaces: number | null;
}): MunicipalOccupancyState {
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
  };
}

/** The sentence that stands where no free places are shown. */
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
};
