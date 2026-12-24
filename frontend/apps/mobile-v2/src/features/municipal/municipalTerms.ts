import type { Translator } from '@/i18n/translate';
import type { MunicipalFacilityPresentation } from './presentMunicipalFacility';

/**
 * The hours of a car park and what the city says about paying, each as one line; null where it says nothing. Only
 * its own words: whether the car park is open now is never worked out from the hours, and no amount of money is shown.
 */
export function municipalTermsText(
  terms: MunicipalFacilityPresentation['terms'],
  t: Translator,
): { hours: string | null; price: string | null } {
  const { openingHours, openAroundTheClock, paid, firstFreeMinutes } = terms;
  const price = [
    paid == null ? null : t(paid ? 'map.municipal.price.paid' : 'map.municipal.price.free'),
    firstFreeMinutes ? t('map.municipal.price.firstFree', { minutes: firstFreeMinutes }) : null,
  ].filter(Boolean);
  return {
    hours: openAroundTheClock
      ? t('map.municipal.hours.aroundTheClock')
      : openingHours
        ? t('map.municipal.hours.daily', {
            opens: openingHours.opens,
            // Midnight is sent as 00:00 too, which reads as if it closed before it opens.
            closes: openingHours.closes === '00:00' ? '24:00' : openingHours.closes,
          })
        : null,
    price: price.length > 0 ? price.join(' · ') : null,
  };
}
