import type { MaterialCommunityIcons } from '@expo/vector-icons';
import { spotFitsVehicle } from '@parkio/types';
import type { LegalStatus, ParkingContext, PublicSpot, SpotVehicleType, VehicleType } from '@parkio/types';
import type { Translator } from '@/i18n/LocaleProvider';

type IconName = keyof typeof MaterialCommunityIcons.glyphMap;

export interface SpotChipModel {
  key: string;
  icon?: IconName;
  label: string;
  /** What a screen reader says when the label is a symbol ("+1"). */
  accessibilityLabel?: string;
  /** The one chip to see first: the place fits the driver's vehicle. */
  selected?: boolean;
}

export interface SpotChipOptions {
  /** Name every size instead of two and "+N" (spot details, where the fit is checked). */
  allSizes?: boolean;
  /** The driver's saved vehicle: says first whether the place is listed for it. */
  vehicle?: VehicleType | null;
}

/** Sizes named one by one before the rest collapse into a "+N" chip. */
const VEHICLE_CHIPS_SHOWN = 2;

export const VEHICLE_ICONS: Record<SpotVehicleType, IconName> = {
  SEDAN: 'car',
  HATCHBACK: 'car-hatchback',
  SUV: 'car-estate',
  VAN: 'van-utility',
  MOTORCYCLE: 'motorbike',
  ANY: 'car-multiple',
};

export const CONTEXT_ICONS: Record<ParkingContext, IconName> = {
  STREET_PARKING: 'road-variant',
  OPEN_PARKING_LOT: 'parking',
  INDOOR_PARKING: 'garage-variant',
  MALL_PARKING: 'storefront-outline',
  RESIDENTIAL_AREA: 'home-city-outline',
  OFFICE_AREA: 'office-building-outline',
  UNKNOWN: 'help-circle-outline',
};

export const LEGAL_ICONS: Record<LegalStatus, IconName> = {
  LEGAL: 'gavel',
  UNCERTAIN: 'help-circle-outline',
  ILLEGAL_OR_RISKY: 'alert-octagon-outline',
};

/**
 * Attribute chips for a spot (vehicle fit → context → legal). Only a spot marked
 * ANY reads as "Tüm araçlar", the one size a truck fits (#811, docs/ai-context/02);
 * other sizes show the first two and a "+N" chip for the rest, or all of them with
 * `allSizes`.
 */
export function spotChips(
  spot: Pick<PublicSpot, 'suitableVehicleTypes' | 'parkingContext' | 'legalStatus'>,
  t: Translator,
  { allSizes = false, vehicle }: SpotChipOptions = {},
): SpotChipModel[] {
  const chips: SpotChipModel[] = [];
  const vehicles = spot.suitableVehicleTypes;
  if (vehicle) {
    const fits = spotFitsVehicle(vehicles, vehicle);
    chips.push({
      key: 'fit',
      icon: fits ? 'check-circle-outline' : 'information-outline',
      label: t(fits ? 'spot.vehicle.fits' : 'spot.vehicle.notListed', {
        vehicle: t(`profile.vehicle.${vehicle}`),
      }),
      selected: fits,
    });
  }
  if (vehicles.includes('ANY')) {
    chips.push({ key: 'veh', icon: VEHICLE_ICONS.ANY, label: t('vehicle.ANY') });
  } else {
    const shown = allSizes ? vehicles : vehicles.slice(0, VEHICLE_CHIPS_SHOWN);
    for (const vehicle of shown) {
      chips.push({ key: `veh-${vehicle}`, icon: VEHICLE_ICONS[vehicle], label: t(`vehicle.${vehicle}`) });
    }
    const hidden = vehicles.length - shown.length;
    if (hidden > 0) {
      chips.push({
        key: 'veh-more',
        label: t('vehicle.more', { count: hidden }),
        accessibilityLabel: t('vehicle.moreLabel', { count: hidden }),
      });
    }
  }
  chips.push({
    key: 'ctx',
    icon: CONTEXT_ICONS[spot.parkingContext],
    label: t(`context.${spot.parkingContext}`),
  });
  chips.push({
    key: 'legal',
    icon: LEGAL_ICONS[spot.legalStatus],
    label: t(`legal.${spot.legalStatus}`),
  });
  return chips;
}

/** Short display title: address text, else the context label. */
export function spotTitle(
  spot: Pick<PublicSpot, 'addressText' | 'parkingContext'>,
  t: Translator,
): string {
  const address = spot.addressText?.trim();
  return address && address.length > 0 ? address : t(`context.${spot.parkingContext}`);
}
