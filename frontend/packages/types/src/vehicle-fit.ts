import type { SpotVehicleType } from './parking';
import type { VehicleType } from './user';

/** A spot size that names a vehicle class: every `SpotVehicleType` except the catch-all `ANY`. */
export type SizedSpotVehicleType = Exclude<SpotVehicleType, 'ANY'>;

/**
 * The one mapping between the profile's vehicle (user-service `VehicleType`) and the sizes a spot
 * declares (parking-service `VehicleType`). The two enums stay separate on purpose (#811); the
 * table and the reason for each row are in docs/ai-context/02-domain-rules.md ("Vehicle types").
 *
 * - `SMALL_CAR` is the profile's name for a hatchback.
 * - `TRUCK` has no sized spot: only a spot marked `ANY` fits a truck.
 * - `ANY` is never listed here: {@link spotFitsVehicle} lets it fit every vehicle.
 */
export const SPOT_VEHICLE_TYPES_FOR_VEHICLE: Readonly<
  Record<VehicleType, readonly SizedSpotVehicleType[]>
> = {
  MOTORCYCLE: ['MOTORCYCLE'],
  SMALL_CAR: ['HATCHBACK'],
  SEDAN: ['SEDAN'],
  SUV: ['SUV'],
  VAN: ['VAN'],
  TRUCK: [],
};

/**
 * Whether a spot that lists `spotTypes` fits `vehicle`: the spot is marked `ANY`, or it lists the
 * size the vehicle maps to. A larger size does not imply a smaller one; the share form asks the
 * sharer to select every size that fits.
 */
export function spotFitsVehicle(
  spotTypes: readonly SpotVehicleType[],
  vehicle: VehicleType,
): boolean {
  return (
    spotTypes.includes('ANY') ||
    SPOT_VEHICLE_TYPES_FOR_VEHICLE[vehicle].some((type) => spotTypes.includes(type))
  );
}
