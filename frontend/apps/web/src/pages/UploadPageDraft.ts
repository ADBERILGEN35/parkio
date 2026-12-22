import { LEGAL_STATUSES, PARKING_CONTEXTS, SPOT_VEHICLE_TYPES, VIOLATION_REASONS } from '@parkio/types';
import { z } from 'zod';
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
});

export type ShareDraft = z.infer<typeof shareDraftSchema>;

/** The details this account left behind when its session ended, or null. */
export function readShareDraft(userId: string | undefined): ShareDraft | null {
  return shareDraftSchema.safeParse(keptShareDraft(userId)).data ?? null;
}
