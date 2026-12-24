import { LEGAL_STATUSES, PARKING_CONTEXTS, SPOT_VEHICLE_TYPES, VIOLATION_REASONS } from '@parkio/types';
import { z } from 'zod';
import type { PlaceJustLeft } from '@/data/parking/placeJustLeft';
import { keptShareDraft } from '@/lib/shareDraft';

/** A coordinate field holds what was typed, or the number the map or a search gave it. */
const coordinate = z.union([z.string(), z.number()]).optional().catch(undefined);

/**
 * What the wizard keeps of a share whose session ended; the photo is not part of it (D-P19). Read
 * field by field: an older version of the app may have written it, and a field it does not know
 * starts empty instead of losing the others.
 */
const shareDraftSchema = z.object({
  values: z.object({
    latitude: coordinate,
    longitude: coordinate,
    addressText: z.string().catch(''),
    description: z.string().catch(''),
    manualLocationEdited: z.boolean().catch(false),
    suitableVehicleTypes: z.array(z.enum(SPOT_VEHICLE_TYPES)).catch([]),
    parkingContext: z.enum(PARKING_CONTEXTS).optional().catch(undefined),
    legalStatus: z.enum(LEGAL_STATUSES).optional().catch(undefined),
    violationReasons: z.array(z.enum(VIOLATION_REASONS)).catch([]),
  }),
  /** The place the pin stands for, the address it filled and where it is: see the Location step. */
  locationLabel: z.string().nullable().catch(null),
  autoAddress: z.string().nullable().catch(null),
  place: z.tuple([z.number(), z.number()]).nullable().catch(null),
  /** With a pin at the place just left: when that was. */
  leftAt: z.number().optional().catch(undefined),
});

export type ShareDraft = z.infer<typeof shareDraftSchema>;

/** The details this account left behind when its session ended, or null. */
export function readShareDraft(userId: string | undefined): ShareDraft | null {
  return shareDraftSchema.safeParse(keptShareDraft(userId)).data ?? null;
}

/**
 * A share with its pin at the place just left, `label` in words. What the driver had entered before stays;
 * the pin of then goes, with the address that a search had filled in for it.
 */
export function shareFrom(
  { latitude, longitude, leftAt }: PlaceJustLeft,
  label: string,
  before: ShareDraft | null,
): ShareDraft {
  const { values, autoAddress } = before ?? shareDraftSchema.parse({ values: {} });
  const place: [number, number] = [Number(latitude.toFixed(6)), Number(longitude.toFixed(6))];
  return {
    values: {
      ...values,
      latitude: place[0],
      longitude: place[1],
      manualLocationEdited: false,
      addressText: values.addressText === autoAddress ? '' : values.addressText,
    },
    locationLabel: label,
    autoAddress: null,
    place,
    leftAt,
  };
}
