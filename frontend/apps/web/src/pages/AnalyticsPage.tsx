import { zodResolver } from '@hookform/resolvers/zod';
import type { ParkioApiError } from '@parkio/api-client';
import type { AnalyticsMetricType, ParkioLocale } from '@parkio/types';
import {
  Button,
  Card,
  EmptyState,
  Icon,
  Input,
  LoadingState,
  MetricCard,
  PageShell,
} from '@parkio/ui';
import { userAnalyticsLookupSchema, type UserAnalyticsLookupValues } from '@parkio/validation';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { analyticsKeys } from '@/data/keys';
import { INTL_LOCALE } from '@/i18n/config';
import { fieldErrorMessage } from '@/lib/fieldErrorMessage';
import i18n from 'i18next';
import { StaffQueryError } from './admin/StaffQueryError';

/**
 * Platform analytics dashboard (ADMIN via manifest policy + gateway). KPI
 * cards plus plain tables — no chart library yet. None of the analytics
 * endpoints take query parameters, so there is nothing to filter client-side.
 */
export function AnalyticsPage() {
  const { t } = useTranslation('analytics');

  return (
    <PageShell title={t('title')}>
      <div className="flex flex-col gap-lg">
        <OverviewCard />
        <div className="grid grid-cols-1 gap-lg lg:grid-cols-2 lg:items-start">
          <ParkingCard />
          <MetricsCard />
        </div>
        <DailyCard />
        <UserLookupCard />
      </div>
    </PageShell>
  );
}

function intlLocale(): string {
  return INTL_LOCALE[i18n.language as ParkioLocale] ?? INTL_LOCALE.tr;
}

/** Counts and sums in the app language's grouping; float noise is cut at two decimals. */
function formatNumber(value: number): string {
  return new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2 }).format(value);
}

/**
 * analytics-service books a day in UTC (`2026-12-09`). It is shown as that calendar day, in the
 * app language, and the column says UTC: an event at 01:30 Istanbul time is on the day before.
 */
function formatUtcDay(day: string): string {
  const time = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(time)) return day;
  return new Intl.DateTimeFormat(intlLocale(), { dateStyle: 'medium', timeZone: 'UTC' }).format(time);
}

const METRIC_ICON: Record<AnalyticsMetricType, string> = {
  PARKING_CREATED: 'add_location_alt',
  PARKING_VERIFIED: 'verified',
  PARKING_CLAIMED: 'how_to_reg',
  PARKING_REJECTED: 'cancel',
  PARKING_SESSION_STARTED_MANUAL: 'local_parking',
  PARKING_SESSION_STARTED_COMMUNITY: 'groups',
  PARKING_SESSION_STARTED_OTHER: 'directions_car',
  PARKING_SESSION_COMPLETED: 'task_alt',
  PARKING_SESSION_CANCELLED: 'event_busy',
  PARKING_SESSION_HISTORY_DELETED: 'history',
  POINTS_EARNED: 'stars',
  LEVEL_UP: 'military_tech',
  NOTIFICATION_CREATED: 'notifications',
};

function OverviewCard() {
  const { analyticsApi } = useParkioSdk();
  const { t } = useTranslation('analytics');

  const query = useQuery({
    queryKey: analyticsKeys.overview(),
    queryFn: analyticsApi.getAnalyticsOverview,
  });

  return (
    <Card title={t('overview.title')}>
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.isError ? (
        <StaffQueryError error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : (
        <div className="grid grid-cols-2 gap-md md:grid-cols-3 xl:grid-cols-4">
          <MetricCard
            label={t('overview.spotsCreated')}
            value={formatNumber(query.data.totalParkingCreated)}
            icon="add_location_alt"
          />
          <MetricCard
            label={t('overview.verifications')}
            value={formatNumber(query.data.totalParkingVerified)}
            icon="verified"
          />
          <MetricCard label={t('overview.claims')} value={formatNumber(query.data.totalParkingClaimed)} icon="how_to_reg" />
          <MetricCard
            label={t('overview.rejections')}
            value={formatNumber(query.data.totalParkingRejected)}
            icon="cancel"
          />
          <MetricCard label={t('overview.pointsEarned')} value={formatNumber(query.data.totalPointsEarned)} icon="stars" />
          <MetricCard label={t('overview.levelUps')} value={formatNumber(query.data.totalLevelUps)} icon="military_tech" />
          <MetricCard
            label={t('overview.notifications')}
            value={formatNumber(query.data.totalNotificationsCreated)}
            icon="notifications"
          />
        </div>
      )}
    </Card>
  );
}

function DailyCard() {
  const { analyticsApi } = useParkioSdk();
  const { t } = useTranslation('analytics');

  const query = useQuery({
    queryKey: analyticsKeys.daily(),
    queryFn: analyticsApi.getDailyAnalytics,
  });

  return (
    <Card title={t('daily.title')}>
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.isError ? (
        <StaffQueryError error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : query.data.length === 0 ? (
        <EmptyState icon="calendar_month" title={t('daily.emptyTitle')} />
      ) : (
        <DataTable
          headers={[
            t('daily.headers.date'),
            t('daily.headers.metric'),
            t('daily.headers.events'),
            t('daily.headers.sum'),
          ]}
        >
          {newestDayFirst(query.data).map((row) => (
            <tr key={`${row.date}-${row.metricType}`} className="border-t border-outline-variant/30">
              <Td>{formatUtcDay(row.date)}</Td>
              <Td>
                <MetricLabel type={row.metricType} />
              </Td>
              <Td>{formatNumber(row.eventCount)}</Td>
              <Td>{formatNumber(row.sumValue)}</Td>
            </tr>
          ))}
        </DataTable>
      )}
    </Card>
  );
}

function ParkingCard() {
  const { analyticsApi } = useParkioSdk();
  const { t } = useTranslation('analytics');

  const query = useQuery({
    queryKey: analyticsKeys.parking(),
    queryFn: analyticsApi.getParkingAnalytics,
  });

  return (
    <Card title={t('parking.title')}>
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.isError ? (
        <StaffQueryError error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : query.data.length === 0 ? (
        <EmptyState icon="filter_alt" title={t('parking.emptyTitle')} />
      ) : (
        <DataTable
          headers={[t('parking.headers.metric'), t('parking.headers.events'), t('parking.headers.sum')]}
        >
          {query.data.map((row) => (
            <tr key={row.metricType} className="border-t border-outline-variant/30">
              <Td>
                <MetricLabel type={row.metricType} />
              </Td>
              <Td>{formatNumber(row.eventCount)}</Td>
              <Td>{formatNumber(row.sumValue)}</Td>
            </tr>
          ))}
        </DataTable>
      )}
    </Card>
  );
}

function MetricsCard() {
  const { analyticsApi } = useParkioSdk();
  const { t } = useTranslation('analytics');

  const query = useQuery({
    queryKey: analyticsKeys.metrics(),
    queryFn: analyticsApi.getAnalyticsMetrics,
  });

  return (
    <Card title={t('metrics.title')}>
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.isError ? (
        <StaffQueryError error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : query.data.length === 0 ? (
        <EmptyState icon="analytics" title={t('metrics.emptyTitle')} />
      ) : (
        <DataTable
          headers={[
            t('metrics.headers.metric'),
            t('metrics.headers.totalCount'),
            t('metrics.headers.totalValue'),
          ]}
        >
          {query.data.map((row) => (
            <tr key={row.metricType} className="border-t border-outline-variant/30">
              <Td>
                <MetricLabel type={row.metricType} />
              </Td>
              <Td>{formatNumber(row.totalCount)}</Td>
              <Td>{formatNumber(row.totalValue)}</Td>
            </tr>
          ))}
        </DataTable>
      )}
    </Card>
  );
}

/**
 * The backend restricts `/analytics/users/{userId}` to the caller's own id —
 * any other id returns 403 FORBIDDEN even for moderators/admins, so this lookup
 * is mostly useful with "Use my id".
 */
function UserLookupCard() {
  const { analyticsApi } = useParkioSdk();
  const { t } = useTranslation('analytics');
  const ownUserId = useAuthStore((s) => s.user?.id ?? null);
  const [lookupUserId, setLookupUserId] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors },
  } = useForm<UserAnalyticsLookupValues>({
    resolver: zodResolver(userAnalyticsLookupSchema),
    defaultValues: { userId: '' },
  });

  const query = useQuery({
    queryKey: analyticsKeys.user(lookupUserId ?? ''),
    queryFn: () => analyticsApi.getUserAnalytics(lookupUserId as string),
    enabled: lookupUserId !== null,
  });

  const onSubmit = handleSubmit((values) => {
    // The same id again (after a failure, say) asks again; a new id starts its own query.
    if (values.userId === lookupUserId) void query.refetch();
    else setLookupUserId(values.userId);
  });

  return (
    <Card title={t('userLookup.title')}>
      <p className="m-0 mb-sm flex items-start gap-xs text-label-sm text-on-surface-variant">
        <Icon name="info" className="text-[16px] leading-none" />
        {t('userLookup.info')}
      </p>
      <form onSubmit={onSubmit}>
        <fieldset disabled={query.isFetching} className="m-0 flex flex-col gap-sm border-0 p-0">
          <Input
            label={t('userLookup.userIdLabel')}
            placeholder={t('userLookup.userIdPlaceholder')}
            className="font-mono"
            error={fieldErrorMessage(t, errors.userId, {
              label: t('userLookup.userIdLabel'),
              issues: { invalid_string: 'userLookup.invalidId' },
            })}
            {...register('userId')}
          />
          <div className="flex flex-wrap gap-sm">
            <Button type="submit" disabled={query.isFetching}>
              {query.isFetching ? t('userLookup.loading') : t('userLookup.fetch')}
            </Button>
            {ownUserId ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => setValue('userId', ownUserId, { shouldValidate: true })}
              >
                {t('userLookup.useMyId')}
              </Button>
            ) : null}
          </div>
        </fieldset>
      </form>

      {lookupUserId === null ? null : query.isPending ? (
        <div className="mt-sm">
          <LoadingState label={t('common:actions.loading')} />
        </div>
      ) : query.isError ? (
        <div className="mt-sm">
          <StaffQueryError
            error={query.error}
            mapper={(error) => mapUserLookupError(t, error)}
            onRetry={query.refetch}
            retrying={query.isFetching}
          />
        </div>
      ) : query.data.length === 0 ? (
        <div className="mt-sm">
          <EmptyState icon="person_search" title={t('userLookup.emptyTitle')} />
        </div>
      ) : (
        <div className="mt-md">
          <DataTable
            headers={[
              t('userLookup.headers.metric'),
              t('userLookup.headers.events'),
              t('userLookup.headers.sum'),
            ]}
          >
            {query.data.map((row) => (
              <tr key={row.metricType} className="border-t border-outline-variant/30">
                <Td>
                  <MetricLabel type={row.metricType} />
                </Td>
                <Td>{formatNumber(row.eventCount)}</Td>
                <Td>{formatNumber(row.sumValue)}</Td>
              </tr>
            ))}
          </DataTable>
        </div>
      )}
    </Card>
  );
}

/** Today's rows first; the server sends the whole history oldest first. */
function newestDayFirst<T extends { date: string; metricType: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    a.date === b.date ? a.metricType.localeCompare(b.metricType) : a.date < b.date ? 1 : -1,
  );
}

/* ------------------------------------------------------------------------- */
/* Table primitives                                                           */
/* ------------------------------------------------------------------------- */

function DataTable({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-body-md">
        <thead>
          <tr>
            {headers.map((header) => (
              <th
                key={header}
                className="px-sm py-xs text-left text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant"
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Td({ children }: { children: ReactNode }) {
  return <td className="px-sm py-sm text-on-surface">{children}</td>;
}

function MetricLabel({ type }: { type: AnalyticsMetricType }) {
  const { t } = useTranslation('analytics');
  const key = `metricType.${type}`;
  const translated = t(key);
  const label = translated === key ? i18n.t('common:unknownEnum') : translated;

  return (
    <span className="flex items-center gap-xs">
      <Icon
        name={METRIC_ICON[type] ?? 'analytics'}
        className="text-[16px] leading-none text-on-surface-variant"
      />
      {label}
    </span>
  );
}

/** Friendly wording for the own-analytics-only restriction; null falls back to ApiError. */
function mapUserLookupError(t: TFunction<'analytics'>, error: ParkioApiError): string | null {
  if (error.status === 403) {
    return t('userLookup.errorForbidden');
  }
  return null;
}
