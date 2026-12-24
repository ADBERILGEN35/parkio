import { useQuery } from '@tanstack/react-query';
import { VEHICLE_TYPES, type VehicleType } from '@parkio/types';
import { myVehicleQueryOptions } from '@/data/query-options/me';

/**
 * The type of the vehicle the driver saved in the profile, or null: none saved, not read (yet), or a
 * type this build does not know. Saving another one there reaches this at once, through the cache.
 */
export function useSavedVehicleType(enabled: boolean): VehicleType | null {
  const { data } = useQuery({ ...myVehicleQueryOptions(), staleTime: 5 * 60_000, enabled });
  const type = data?.vehicleType;
  return enabled && type && VEHICLE_TYPES.includes(type) ? type : null;
}
