/**
 * Analytics contracts — mirrors analytics-service presentation DTOs exactly.
 * All endpoints are read-only GETs. `/daily` and `/points-refunds` take an optional range of UTC
 * days ({@link AnalyticsDateRange}); the others take no query parameters (no metric filters exist).
 * `TimeGranularity` exists in the backend domain but is never returned or accepted, so it is not
 * typed here.
 */

/**
 * Mirrors `AnalyticsMetricType` — the wire format is the enum name as a string.
 * `frontend/scripts/contracts/enum-labels.mjs` checks that this list and the enum name the same
 * constants, each with a web label (#809).
 */
export const ANALYTICS_METRIC_TYPES = [
  'PARKING_CREATED',
  'PARKING_VERIFIED',
  'PARKING_CLAIMED',
  'PARKING_REJECTED',
  'PARKING_SESSION_STARTED_MANUAL',
  'PARKING_SESSION_STARTED_COMMUNITY',
  'PARKING_SESSION_STARTED_OTHER',
  'PARKING_SESSION_COMPLETED',
  'PARKING_SESSION_CANCELLED',
  'PARKING_SESSION_HISTORY_DELETED',
  'POINTS_EARNED',
  'LEVEL_UP',
  'NOTIFICATION_CREATED',
  // Raw-event kinds only: the metric endpoints never report them (`isReported()` in the backend).
  'POINTS_PENALTY_REFUNDED',
  'POINTS_REWARD_REVERSED',
  'PARKING_CLAIM_UNDONE',
] as const;

export type AnalyticsMetricType = (typeof ANALYTICS_METRIC_TYPES)[number];

/**
 * Range of `GET /analytics/daily` and `GET /analytics/points-refunds`: UTC days as ISO dates
 * (`YYYY-MM-DD`), both inclusive and both optional. Without `to` the range ends today (UTC); without
 * `from` it starts 365 days before `to`. At most 366 days; a longer range, or `from` after `to`, is
 * refused with 400 `INVALID_REQUEST` naming the parameter in `fieldErrors`.
 */
export interface AnalyticsDateRange {
  from?: string;
  to?: string;
}

/** Mirrors `DailyPointsRefundsResponse`: penalties given back and rewards taken back on one UTC day. */
export interface DailyPointsRefunds {
  date: string;
  penaltyRefunds: number;
  penaltyRefundPoints: number;
  rewardReversals: number;
  rewardReversalPoints: number;
}

/** Mirrors `OverviewResponse` — platform KPI overview (lifetime totals). */
export interface AnalyticsOverview {
  totalParkingCreated: number;
  totalParkingVerified: number;
  totalParkingClaimed: number;
  totalParkingRejected: number;
  totalPointsEarned: number;
  totalLevelUps: number;
  totalNotificationsCreated: number;
}

/** Backend DTO name alias. */
export type OverviewResponse = AnalyticsOverview;

/** Mirrors `DailySnapshotResponse` — one day/metric data point ("yyyy-MM-dd" date). */
export interface DailyAnalytics {
  date: string;
  metricType: AnalyticsMetricType;
  eventCount: number;
  sumValue: number;
}

/** Backend DTO name alias. */
export type DailySnapshotResponse = DailyAnalytics;

/** Mirrors `UserSnapshotResponse` — one user/metric aggregate row. */
export interface UserAnalytics {
  userId: string;
  metricType: AnalyticsMetricType;
  eventCount: number;
  sumValue: number;
}

/** Backend DTO name alias. */
export type UserSnapshotResponse = UserAnalytics;

/** Mirrors `ParkingSnapshotResponse` — one parking-funnel metric aggregate. */
export interface ParkingAnalytics {
  metricType: AnalyticsMetricType;
  eventCount: number;
  sumValue: number;
}

/** Backend DTO name alias. */
export type ParkingSnapshotResponse = ParkingAnalytics;

/** Mirrors `MetricResponse` — a single metric's lifetime totals. */
export interface AnalyticsMetric {
  metricType: AnalyticsMetricType;
  totalCount: number;
  totalValue: number;
}

/** Backend DTO name alias. */
export type MetricResponse = AnalyticsMetric;
