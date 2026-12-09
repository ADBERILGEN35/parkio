import { z } from 'zod';
import { VEHICLE_TYPES, type SmartReturnSettings } from '@parkio/types';

// Mirrors user-service UserPreference.MIN_RADIUS_METERS / MAX_RADIUS_METERS.
export const PREFERRED_RADIUS_MIN_METERS = 100;
export const PREFERRED_RADIUS_MAX_METERS = 50_000;
export const SMART_RETURN_LEAD_MINUTES_MIN = 5;
export const SMART_RETURN_LEAD_MINUTES_MAX = 120;

/**
 * Profile edit form. Empty strings mean "not provided" — the app omits them
 * from the PATCH body (backend treats null/absent as "leave unchanged").
 */
export const profileUpdateSchema = z.object({
  displayName: z
    .string()
    .trim()
    .max(50, 'Display name must be at most 50 characters')
    .refine((v) => v === '' || v.length >= 2, 'Display name must be at least 2 characters'),
  phoneNumber: z.string().trim().max(32, 'Phone number must be at most 32 characters'),
  city: z.string().trim().max(100, 'City must be at most 100 characters'),
});

export const preferencesUpdateSchema = z.object({
  preferredLocale: z.enum(['tr', 'en']).optional(),
  preferredRadiusMeters: z.coerce
    .number()
    .int('Radius must be a whole number')
    .min(PREFERRED_RADIUS_MIN_METERS, `Radius must be at least ${PREFERRED_RADIUS_MIN_METERS} m`)
    .max(PREFERRED_RADIUS_MAX_METERS, `Radius must be at most ${PREFERRED_RADIUS_MAX_METERS} m`),
  notificationsEnabled: z.boolean(),
});

/** Mirrors user-service `UserVehicleProfile.PLATE_MAX_LENGTH`, counted on the stored form. */
export const PLATE_MAX_LENGTH = 16;

/**
 * The form user-service stores a plate in: trimmed, then upper-cased with the locale-independent
 * Unicode mapping (Java `toUpperCase(Locale.ROOT)`), so "ı" and "i" both become "I" whatever the
 * device language is, and "ß" becomes "SS". Use it to show the saved value after a save.
 */
export function normalizePlate(plate: string): string {
  // Java String#trim removes only U+0000 to U+0020, so a no-break space stays, as on the server.
  // String#toUpperCase is locale-independent by specification, unlike toLocaleUpperCase.
  let start = 0;
  let end = plate.length;
  while (start < end && plate.charCodeAt(start) <= 0x20) start += 1;
  while (end > start && plate.charCodeAt(end - 1) <= 0x20) end -= 1;
  return plate.slice(start, end).toUpperCase();
}

/** Vehicle upsert form. Empty vehicle type / plate clear the stored value (PUT replaces). */
export const vehicleUpsertSchema = z.object({
  vehicleType: z.enum(VEHICLE_TYPES).or(z.literal('')),
  plate: z
    .string()
    .trim()
    .superRefine((plate, ctx) => {
      // Upper-casing can lengthen a plate, and the server checks the length after it.
      if (normalizePlate(plate).length > PLATE_MAX_LENGTH) {
        ctx.addIssue({
          code: z.ZodIssueCode.too_big,
          maximum: PLATE_MAX_LENGTH,
          type: 'string',
          inclusive: true,
          message: `Plate must be at most ${PLATE_MAX_LENGTH} characters`,
        });
      }
    }),
});

/** Messages of the Smart Return forms. Web passes its localized copy (#675); the default is English. */
export interface SmartReturnFormMessages {
  latitudeRange: string;
  longitudeRange: string;
  homeLabelMax: string;
  timeFormat: string;
  leadMinutesInteger: string;
  leadMinutesMin: string;
  leadMinutesMax: string;
  homeRequired: string;
}

export const SMART_RETURN_FORM_MESSAGES_EN: SmartReturnFormMessages = {
  latitudeRange: 'Latitude must be between -90 and 90',
  longitudeRange: 'Longitude must be between -180 and 180',
  homeLabelMax: 'Home label must be at most 160 characters',
  timeFormat: 'Use HH:mm time',
  leadMinutesInteger: 'Lead time must be a whole number',
  leadMinutesMin: `Lead time must be at least ${SMART_RETURN_LEAD_MINUTES_MIN} minutes`,
  leadMinutesMax: `Lead time must be at most ${SMART_RETURN_LEAD_MINUTES_MAX} minutes`,
  homeRequired: 'Choose a saved home area before enabling Smart Return',
};

/** The forms' time format. user-service writes LocalTime as "HH:mm:ss"; the forms convert it first. */
const HH_MM_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function buildSmartReturnSettingsSchema(messages: SmartReturnFormMessages) {
  return z
    .object({
      enabled: z.boolean(),
      homeLatitude: z.coerce
        .number()
        .min(-90, messages.latitudeRange)
        .max(90, messages.latitudeRange)
        .nullable(),
      homeLongitude: z.coerce
        .number()
        .min(-180, messages.longitudeRange)
        .max(180, messages.longitudeRange)
        .nullable(),
      homeLabel: z.string().trim().max(160, messages.homeLabelMax),
      defaultReturnTime: z.string().regex(HH_MM_TIME, messages.timeFormat),
      reminderLeadMinutes: z.coerce
        .number()
        .int(messages.leadMinutesInteger)
        .min(SMART_RETURN_LEAD_MINUTES_MIN, messages.leadMinutesMin)
        .max(SMART_RETURN_LEAD_MINUTES_MAX, messages.leadMinutesMax),
    })
    .refine((v) => !v.enabled || (v.homeLatitude !== null && v.homeLongitude !== null), {
      message: messages.homeRequired,
      path: ['homeLatitude'],
    });
}

export function buildSmartReturnTodaySchema(messages: Pick<SmartReturnFormMessages, 'timeFormat'>) {
  return z.object({
    returnTime: z.string().regex(HH_MM_TIME, messages.timeFormat),
  });
}

export const smartReturnSettingsSchema = buildSmartReturnSettingsSchema(SMART_RETURN_FORM_MESSAGES_EN);

export const smartReturnTodaySchema = buildSmartReturnTodaySchema(SMART_RETURN_FORM_MESSAGES_EN);

/**
 * "HH:mm" for a time input, from user-service's ISO LocalTime ("18:30:00", or "18:30:00.5"),
 * or from "HH:mm" itself. Null for anything else (#675).
 */
export function toSmartReturnTimeInput(value: string | null | undefined): string | null {
  const match = value ? /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d{1,9})?)?$/.exec(value) : null;
  return match ? `${match[1]}:${match[2]}` : null;
}

/** The device-local calendar day of `date`, as "YYYY-MM-DD". */
export function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Smart Return settings as of the local day `today` ("YYYY-MM-DD", see {@link localDayKey}).
 * An answer or plan from an earlier day counts as not answered, as in user-service, so a
 * response cached before midnight never shows yesterday's plan (#717). A response without
 * `todayDate`, from a user-service older than #717, is returned as it is.
 */
export function smartReturnSettingsOnDay(
  settings: SmartReturnSettings,
  today: string,
): SmartReturnSettings {
  if (!settings.todayDate || settings.todayDate >= today) {
    return settings;
  }
  return {
    ...settings,
    todayStatus: 'UNKNOWN',
    todayExpectedReturnAt: null,
    todayReturnCheckCompletedAt: null,
    todayNotificationSentAt: null,
    todayDate: null,
  };
}

export type ProfileUpdateFormValues = z.infer<typeof profileUpdateSchema>;
export type PreferencesUpdateFormValues = z.infer<typeof preferencesUpdateSchema>;
export type VehicleUpsertFormValues = z.infer<typeof vehicleUpsertSchema>;
export type SmartReturnSettingsFormValues = z.infer<typeof smartReturnSettingsSchema>;
export type SmartReturnTodayFormValues = z.infer<typeof smartReturnTodaySchema>;
