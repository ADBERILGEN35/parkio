import type { AxiosInstance } from 'axios';
import type {
  AnalyticsDateRange,
  AnalyticsMetric,
  AnalyticsOverview,
  DailyAnalytics,
  DailyPointsRefunds,
  ParkingAnalytics,
  UserAnalytics,
} from '@parkio/types';

/**
 * A reader of daily rows over an optional {@link AnalyticsDateRange}. The call without a range is
 * its own signature so the reader can still be handed to a query as it is: the context a query
 * passes has neither `from` nor `to`, so it reads the server's default range.
 */
export interface DailyRangeReader<T> {
  (): Promise<T[]>;
  (range?: AnalyticsDateRange): Promise<T[]>;
}

/**
 * Analytics endpoints. `/daily` and `/points-refunds` take an optional range of UTC days; the
 * others accept no query parameters (there are no granularity or metric filters on the backend).
 */
export function createAnalyticsApi(client: AxiosInstance) {
  const daily =
    <T>(path: string): DailyRangeReader<T> =>
    (range?: AnalyticsDateRange) =>
      client
        .get<T[]>(path, { params: { from: range?.from || undefined, to: range?.to || undefined } })
        .then((r) => r.data);

  return {
    getAnalyticsOverview(): Promise<AnalyticsOverview> {
      return client.get<AnalyticsOverview>('/analytics/overview').then((r) => r.data);
    },

    getDailyAnalytics: daily<DailyAnalytics>('/analytics/daily'),

    /** Penalties given back and rewards taken back per UTC day; days without any are absent. */
    getDailyPointsRefunds: daily<DailyPointsRefunds>('/analytics/points-refunds'),

    /**
     * The backend only allows fetching the authenticated user's own analytics —
     * any other id returns 403 FORBIDDEN, regardless of role.
     */
    getUserAnalytics(userId: string): Promise<UserAnalytics[]> {
      return client.get<UserAnalytics[]>(`/analytics/users/${userId}`).then((r) => r.data);
    },

    getParkingAnalytics(): Promise<ParkingAnalytics[]> {
      return client.get<ParkingAnalytics[]>('/analytics/parking').then((r) => r.data);
    },

    getAnalyticsMetrics(): Promise<AnalyticsMetric[]> {
      return client.get<AnalyticsMetric[]>('/analytics/metrics').then((r) => r.data);
    },
  };
}

export type AnalyticsApi = ReturnType<typeof createAnalyticsApi>;
