import { describe, expect, it } from 'vitest';
import { SPOT_VEHICLE_TYPES, type SpotVehicleType } from './parking';
import { VEHICLE_TYPES } from './user';
import { SPOT_VEHICLE_TYPES_FOR_VEHICLE, spotFitsVehicle } from './vehicle-fit';

/**
 * #811: the profile's vehicle (user-service `VehicleType`) and a spot's fit (parking-service
 * `VehicleType`) are two vocabularies. This is the one mapping between them, documented in
 * docs/ai-context/02-domain-rules.md ("Vehicle types").
 */
describe('vehicle fit mapping (#811)', () => {
  const SIZED_SPOT_TYPES = SPOT_VEHICLE_TYPES.filter((type) => type !== 'ANY');

  it('lets a spot marked for any vehicle fit every profile vehicle', () => {
    for (const vehicle of VEHICLE_TYPES) {
      expect({ vehicle, fits: spotFitsVehicle(['ANY'], vehicle) }).toEqual({ vehicle, fits: true });
    }
  });

  it('matches a small car to a hatchback spot, and to no other size', () => {
    expect(spotFitsVehicle(['HATCHBACK'], 'SMALL_CAR')).toBe(true);
    for (const type of SIZED_SPOT_TYPES.filter((candidate) => candidate !== 'HATCHBACK')) {
      expect({ type, fits: spotFitsVehicle([type], 'SMALL_CAR') }).toEqual({ type, fits: false });
    }
  });

  it.each(['MOTORCYCLE', 'SEDAN', 'SUV', 'VAN'] as const)(
    'matches a %s to the spot size of the same name only',
    (vehicle) => {
      expect(spotFitsVehicle([vehicle], vehicle)).toBe(true);
      for (const type of SIZED_SPOT_TYPES.filter((candidate) => candidate !== vehicle)) {
        expect({ type, fits: spotFitsVehicle([type], vehicle) }).toEqual({ type, fits: false });
      }
    },
  );

  it('fits a truck only on a spot marked for any vehicle', () => {
    expect(SPOT_VEHICLE_TYPES_FOR_VEHICLE.TRUCK).toEqual([]);
    expect(spotFitsVehicle([...SIZED_SPOT_TYPES], 'TRUCK')).toBe(false);
    expect(spotFitsVehicle(['VAN', 'ANY'], 'TRUCK')).toBe(true);
  });

  it('fits when any one of the listed sizes matches', () => {
    expect(spotFitsVehicle(['SEDAN', 'HATCHBACK'], 'SMALL_CAR')).toBe(true);
    expect(spotFitsVehicle(['SEDAN', 'SUV'], 'VAN')).toBe(false);
  });

  it('fits nothing when a spot lists no size', () => {
    for (const vehicle of VEHICLE_TYPES) {
      expect(spotFitsVehicle([], vehicle)).toBe(false);
    }
  });

  // Every spot size except ANY has exactly one profile counterpart, so each option of the upload
  // form can name the profile vehicle it serves, and a new enum value cannot slip in unmapped.
  it('gives every sized spot type exactly one profile vehicle', () => {
    const owners = new Map<SpotVehicleType, string[]>();
    for (const vehicle of VEHICLE_TYPES) {
      for (const type of SPOT_VEHICLE_TYPES_FOR_VEHICLE[vehicle]) {
        owners.set(type, [...(owners.get(type) ?? []), vehicle]);
      }
    }
    for (const type of SIZED_SPOT_TYPES) {
      expect({ type, owners: owners.get(type) ?? [] }).toEqual({
        type,
        owners: [expect.any(String)],
      });
    }
    expect(owners.has('ANY')).toBe(false);
  });
});
