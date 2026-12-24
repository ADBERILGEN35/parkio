import {
  municipalAvailabilityCopyKey,
  municipalClosedNow,
  municipalFreshnessCopyKey,
  municipalOccupancyPresentationKind,
  type MunicipalFreshnessClock,
  type MunicipalOccupancyPresentationKind,
} from '@parkio/geo';
import type { MunicipalFacility } from '@parkio/types';
import type { TFunction } from 'i18next';
import { formatMonth, formatNumber } from './format';
import { municipalOccupancyAgeLabel, municipalReadingsEnded } from './municipalOccupancyAge';

export interface MunicipalOccupancyText {
  kind: MunicipalOccupancyPresentationKind;
  /** The city calls the car park closed now: who may park there on other days says nothing then. */
  closed?: boolean;
  /** A reading that still holds says there is no free place. */
  full: boolean;
  /** One line for a list row or an accessible name. */
  text: string;
  /** For the map pin; null when there is no number to show. */
  short: string | null;
}

/**
 * "57 boş / 1.200 kapasite", or "Dolu · 200 kapasite" without a free place. For a live or ageing
 * reading, which always has a number of free places.
 */
export function municipalSpacesText(facility: MunicipalFacility, t: TFunction): string {
  const available = formatNumber(facility.availableSpaces as number);
  const capacity = facility.capacityTotal == null ? null : formatNumber(facility.capacityTotal);
  if (facility.availableSpaces === 0) {
    const full = t('municipal.full', { ns: 'map' });
    return capacity === null ? full : `${full} · ${t('municipal.capacityOnly', { ns: 'map', capacity })}`;
  }
  return capacity === null
    ? t('municipal.spacesOnly', { ns: 'map', available })
    : t('municipal.spacesAvailable', { ns: 'map', available, capacity });
}

/** "Belediye listesi, Kasım 2022" for a car park that was copied from a dated list of the city. */
export function municipalListText({ sourceListDate }: MunicipalFacility, t: TFunction): string | null {
  const month = sourceListDate ? formatMonth(sourceListDate) : null;
  return month && t('municipal.cityList', { ns: 'map', month });
}

/**
 * The status badge of the card and the detail page: how far the occupancy can be trusted, or, for a row
 * that was copied from a list of the city, how old that list is.
 */
export function municipalStatusText(
  facility: MunicipalFacility,
  clock: MunicipalFreshnessClock | undefined,
  t: TFunction,
): string {
  const kind = municipalOccupancyPresentationKind(facility, clock);
  const list = kind === 'static' ? municipalListText(facility, t) : null;
  if (list) return list;
  const key = municipalReadingsEnded(facility, kind, clock) ? 'ended' : municipalFreshnessCopyKey(kind);
  return t(`municipal.freshness.${key}`, { ns: 'map' });
}

/**
 * The "Müsaitlik" line of the card and the detail page: the free places, or why there is no number of
 * them. The capacity stands beside that whenever it is known, and alone while the car park is closed.
 */
export function municipalAvailabilityText(
  facility: MunicipalFacility,
  clock: MunicipalFreshnessClock | undefined,
  t: TFunction,
): string | null {
  const kind = municipalOccupancyPresentationKind(facility, clock);
  if (kind === 'live' || kind === 'aging') return municipalSpacesText(facility, t);
  const capacity =
    facility.capacityTotal == null
      ? null
      : t('municipal.capacityOnly', { ns: 'map', capacity: formatNumber(facility.capacityTotal) });
  if (municipalClosedNow(facility, clock)) return capacity;
  const why = t(`municipal.${municipalAvailabilityCopyKey(kind)}`, { ns: 'map' });
  return capacity === null ? why : `${why} · ${capacity}`;
}

/** A street is not closed: nobody runs the parking there now. */
export function municipalClosedText(facility: MunicipalFacility, t: TFunction): string {
  return t(facility.facilityType === 'ON_STREET' ? 'municipal.closedStreet' : 'municipal.closed', { ns: 'map' });
}

/**
 * What a list row, a map pin and their accessible names say about a car park's occupancy. Only a
 * live or ageing reading gives a number, and an ageing one says how old it is; an out-of-date or
 * missing one is called that.
 */
export function municipalOccupancyText(
  facility: MunicipalFacility,
  clock: MunicipalFreshnessClock | undefined,
  t: TFunction,
): MunicipalOccupancyText {
  const kind = municipalOccupancyPresentationKind(facility, clock);
  if (municipalClosedNow(facility, clock)) {
    return { kind, closed: true, full: false, text: municipalClosedText(facility, t), short: null };
  }
  if (kind !== 'live' && kind !== 'aging') {
    const key = kind === 'stale_live' ? 'municipal.occupancyStale' : 'municipal.occupancyUnknown';
    return { kind, full: false, text: t(key, { ns: 'map' }), short: null };
  }
  const full = facility.availableSpaces === 0;
  const spaces = municipalSpacesText(facility, t);
  const short = full ? t('municipal.full', { ns: 'map' }) : formatNumber(facility.availableSpaces as number);
  if (kind === 'live') return { kind, full, text: spaces, short };
  const age =
    municipalOccupancyAgeLabel(facility, kind, clock) ?? t('municipal.freshness.aging', { ns: 'map' });
  return { kind, full, text: `${spaces} · ${age}`, short: `~${short}` };
}
