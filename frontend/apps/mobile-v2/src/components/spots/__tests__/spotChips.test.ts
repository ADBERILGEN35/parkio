import type { PublicSpot } from '@parkio/types';
import { interpolate, type Translator } from '@/i18n/LocaleProvider';
import { en, tr } from '@/i18n/translations';
import { spotChips } from '../spotChips';

const t: Translator = (key, params) => interpolate(tr[key], params);

function vehicleChips(
  suitableVehicleTypes: PublicSpot['suitableVehicleTypes'],
  options?: Parameters<typeof spotChips>[2],
) {
  return spotChips(
    { suitableVehicleTypes, parkingContext: 'STREET_PARKING', legalStatus: 'LEGAL' },
    t,
    options,
  ).filter((chip) => chip.key.startsWith('veh'));
}

function vehicleLabels(
  suitableVehicleTypes: PublicSpot['suitableVehicleTypes'],
  options?: Parameters<typeof spotChips>[2],
): string[] {
  return vehicleChips(suitableVehicleTypes, options).map((chip) => chip.label);
}

/**
 * #811: "Tüm araçlar" means the spot is marked ANY, the only size a truck fits. A spot that lists
 * several sizes must not read as "Tüm araçlar", or a truck driver takes it for a fit.
 */
describe('spotChips vehicle fit', () => {
  it('shows "Tüm araçlar" for a spot marked for any vehicle', () => {
    expect(vehicleLabels(['ANY'])).toEqual(['Tüm araçlar']);
    expect(vehicleLabels(['SEDAN', 'ANY'])).toEqual(['Tüm araçlar']);
  });

  it('lists one or two sizes as they are', () => {
    expect(vehicleLabels(['SEDAN'])).toEqual(['Sedan']);
    expect(vehicleLabels(['SEDAN', 'HATCHBACK'])).toEqual(['Sedan', 'Hatchback']);
  });

  it('shows two sizes and a count for three or more, never "Tüm araçlar"', () => {
    expect(vehicleLabels(['SEDAN', 'SUV', 'VAN'])).toEqual(['Sedan', 'SUV', '+1']);
    expect(vehicleLabels(['SEDAN', 'HATCHBACK', 'SUV', 'VAN', 'MOTORCYCLE'])).toEqual([
      'Sedan',
      'Hatchback',
      '+3',
    ]);
  });

  it('gives the count chip a spoken label instead of "plus one"', () => {
    const more = vehicleChips(['SEDAN', 'SUV', 'VAN']).find((chip) => chip.key === 'veh-more');
    expect(more?.accessibilityLabel).toBe('1 boyut daha');
  });

  it('lists every size, with no count chip, where the whole list has room (spot details)', () => {
    expect(
      vehicleLabels(['SEDAN', 'HATCHBACK', 'SUV', 'VAN', 'MOTORCYCLE'], { allSizes: true }),
    ).toEqual(['Sedan', 'Hatchback', 'SUV', 'Panelvan', 'Motosiklet']);
    expect(vehicleLabels(['SEDAN', 'ANY'], { allSizes: true })).toEqual(['Tüm araçlar']);
  });

  it('keeps the count and its spoken label in English too', () => {
    expect(interpolate(en['vehicle.more'], { count: 2 })).toBe('+2');
    expect(interpolate(en['vehicle.moreLabel'], { count: 2 })).toBe('and 2 more');
  });
});
