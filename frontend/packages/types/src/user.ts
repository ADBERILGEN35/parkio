/** Vehicle sizes a user may drive — mirrors user-service `VehicleType`. */
export const VEHICLE_TYPES = [
  'MOTORCYCLE',
  'SMALL_CAR',
  'SEDAN',
  'SUV',
  'VAN',
  'TRUCK',
] as const;

export type VehicleType = (typeof VEHICLE_TYPES)[number];

type UserStatus = 'ACTIVE' | 'SUSPENDED' | 'BANNED';
type TrustBand = 'UNTRUSTED' | 'LOW_TRUST' | 'MEDIUM_TRUST' | 'HIGH_TRUST';

/** The caller's own profile (`GET /users/me`) — mirrors `ProfileResponse`. */
export interface Profile {
  /**
   * The internal profile id. The server still sends it (installed apps require it), but no client
   * reads it and a later server may leave it out: use `authUserId` for the account.
   */
  id?: string;
  authUserId: string;
  email: string;
  displayName: string | null;
  phoneNumber: string | null;
  city: string | null;
  status: UserStatus;
  createdAt: string;
}

/** Partial profile update (`PATCH /users/me`). Omitted fields are left unchanged. */
export interface UpdateProfileRequest {
  displayName?: string | null;
  phoneNumber?: string | null;
  city?: string | null;
}

import type { ParkioLocale } from './locale';

/** `GET /users/me/preferences` — mirrors `PreferencesResponse`. */
export interface UserPreference {
  preferredRadiusMeters: number;
  notificationsEnabled: boolean;
  preferredLocale: ParkioLocale;
}

/** Partial preferences update (`PATCH /users/me/preferences`). Omitted fields are left unchanged. */
export interface UpdatePreferenceRequest {
  preferredRadiusMeters?: number | null;
  notificationsEnabled?: boolean | null;
  preferredLocale?: ParkioLocale | null;
}

export type SmartReturnTodayStatus =
  | 'UNKNOWN'
  | 'LEFT_BY_CAR'
  | 'RETURN_CHECK_IN_PROGRESS'
  | 'NOT_BY_CAR'
  | 'CANCELLED';

export interface SmartReturnSettings {
  enabled: boolean;
  homeLatitude: number | null;
  homeLongitude: number | null;
  homeLabel: string | null;
  defaultReturnTime: string | null;
  reminderLeadMinutes: number;
  lastPromptDate: string | null;
  todayStatus: SmartReturnTodayStatus;
  todayExpectedReturnAt: string | null;
  todayReturnCheckCompletedAt: string | null;
  todayNotificationSentAt: string | null;
  /**
   * The local day ("YYYY-MM-DD") that today's answer or plan belongs to; null when not answered
   * today. Absent from a user-service older than #717.
   */
  todayDate?: string | null;
}

export interface UpdateSmartReturnSettingsRequest {
  enabled?: boolean | null;
  homeLatitude?: number | null;
  homeLongitude?: number | null;
  homeLabel?: string | null;
  defaultReturnTime?: string | null;
  reminderLeadMinutes?: number | null;
  /**
   * `true` removes the saved home (location and label). Not with `enabled: true` or home values
   * in the same request. A user-service that predates it ignores the field (unknown properties
   * are not refused), so the home is then kept.
   */
  clearHome?: boolean | null;
}

export interface SmartReturnTodayRequest {
  expectedReturnAt: string;
}

/** `GET /users/me/vehicle` — mirrors `VehicleResponse`. Null fields mean no vehicle is set. */
export interface VehicleProfile {
  vehicleType: VehicleType | null;
  plate: string | null;
}

/** Full vehicle replacement (`PUT /users/me/vehicle`). Null/omitted fields clear the value. */
export interface UpsertVehicleRequest {
  vehicleType?: VehicleType | null;
  plate?: string | null;
}

/** `GET /users/me/stats` — mirrors `StatsResponse` (trust + gamification projection). */
export interface UserStats {
  trustScore: number;
  trustBand: TrustBand;
  totalPoints: number;
  currentLevel: number;
}

/**
 * Public profile of another user (`GET /users/{userId}/public-profile`).
 * Privacy-safe: no email, phone, plate or account status (the owner reads `status`
 * from `GET /users/me`). `userId` is the platform-wide auth user id.
 */
export interface PublicProfile {
  userId: string;
  displayName: string | null;
  city: string | null;
  trustBand: TrustBand;
  currentLevel: number;
  memberSince: string;
}
