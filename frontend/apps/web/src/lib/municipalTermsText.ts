import type { MunicipalFacility } from '@parkio/types';
import type { TFunction } from 'i18next';

/**
 * When a car park is open, in the city's words; null when it does not say. One that is closed now is not
 * called open around the clock: the cities say both of some car parks at the same time.
 */
export function municipalHoursText(
  { openingHours, openAroundTheClock }: Partial<MunicipalFacility>,
  closed: boolean,
  t: TFunction,
): string | null {
  if (openingHours) {
    // The two times alone: most lists name no day. Some write midnight at the end of the day as its beginning.
    return `${openingHours.opens}–${openingHours.closes === '00:00' ? '24:00' : openingHours.closes}`;
  }
  return openAroundTheClock && !closed ? t('municipal.hours.always', { ns: 'map' }) : null;
}

/** Whether parking there costs something, in the city's words and without an amount; null when it does not say. */
export function municipalFeeText(
  { paid, firstFreeMinutes }: Partial<MunicipalFacility>,
  t: TFunction,
): string | null {
  const says: string[] = [];
  if (paid != null) says.push(t(paid ? 'municipal.fee.paid' : 'municipal.fee.free', { ns: 'map' }));
  if (firstFreeMinutes) says.push(t('municipal.fee.firstMinutes', { ns: 'map', minutes: firstFreeMinutes }));
  return says.join(' · ') || null;
}
