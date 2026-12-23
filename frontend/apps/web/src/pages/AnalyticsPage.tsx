import { zodResolver } from '@hookform/resolvers/zod';
import type { ParkioApiError } from '@parkio/api-client';
import type { AnalyticsDateRange, AnalyticsMetricType, ParkioLocale } from '@parkio/types';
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
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { analyticsKeys } from '@/data/keys';
import { INTL_LOCALE } from '@/i18n/config';
import { fieldErrorMessage } from '@/lib/fieldErrorMessage';
import { formatNumber } from '@/lib/format';
import i18n from 'i18next';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';
import { RefreshFailed } from './admin/RefreshFailed';
import { isReadRefused } from './admin/adminPageHelpers';

/**
 * Platform analytics dashboard (ADMIN via manifest policy + gateway). KPI
 * cards plus plain tables — no chart library yet. The daily tables take a range
 * of days; the other endpoints have no query parameters and count everything.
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
  POINTS_PENALTY_REFUNDED: 'add_circle',
  POINTS_REWARD_REVERSED: 'remove_circle',
  PARKING_CLAIM_UNDONE: 'do_not_disturb_on',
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
      <RefreshFailed query={query} className="mb-md" />
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.data === undefined || isReadRefused(query.error) ? (
        <RetryableErrorAlert error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : (
        <div className="grid grid-cols-1 gap-md sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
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

const DAY_MS = 86_400_000;
/** Days the tables show first: the whole history is long, and rarely what is asked. */
const DEFAULT_RANGE_DAYS = 30;
/** analytics-service refuses a longer range. */
const MAX_RANGE_DAYS = 366;

type DayRange = Required<AnalyticsDateRange>;
type RangeProblem = 'missing' | 'reversed' | 'tooLong';

/** The UTC day of an instant, as analytics-service names it (`2026-12-09`). */
function utcDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

function lastDays(days: number): DayRange {
  const now = Date.now();
  return { from: utcDay(now - (days - 1) * DAY_MS), to: utcDay(now) };
}

/** Why the server would refuse a range; null for one it accepts. Both days are included. */
function rangeProblem({ from, to }: DayRange): RangeProblem | null {
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  if (Number.isNaN(days)) return 'missing';
  if (days < 1) return 'reversed';
  return days > MAX_RANGE_DAYS ? 'tooLong' : null;
}

/** The daily rows and the points given back or taken back, for one range of UTC days. */
function DailyCard() {
  const { analyticsApi } = useParkioSdk();
  const { t } = useTranslation('analytics');
  const [range, setRange] = useState(() => lastDays(DEFAULT_RANGE_DAYS));
  const [draft, setDraft] = useState(range);
  const [problem, setProblem] = useState<RangeProblem | null>(null);
  const problemId = useId();

  const query = useQuery({
    queryKey: analyticsKeys.daily(range.from, range.to),
    queryFn: () => analyticsApi.getDailyAnalytics(range),
  });
  const refunds = useQuery({
    queryKey: analyticsKeys.pointsRefunds(range.from, range.to),
    queryFn: () => analyticsApi.getDailyPointsRefunds(range),
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const found = rangeProblem(draft);
    setProblem(found);
    if (found) return;
    if (draft.from !== range.from || draft.to !== range.to) {
      setRange(draft);
      return;
    }
    // The same range again asks again.
    void query.refetch();
    void refunds.refetch();
  };
  const dayInput = (day: keyof DayRange) => (
    <Input
      type="date"
      label={t(`daily.${day}`)}
      value={draft[day]}
      onChange={(event) => setDraft({ ...draft, [day]: event.target.value })}
      aria-invalid={problem ? true : undefined}
      aria-describedby={problem ? problemId : undefined}
    />
  );

  return (
    <Card title={t('daily.title')}>
      <form onSubmit={onSubmit} noValidate className="mb-md flex flex-col gap-sm">
        <div className="flex flex-col gap-sm md:flex-row md:items-end">
          {dayInput('from')}
          {dayInput('to')}
          <Button type="submit" variant="secondary">
            {t('daily.show')}
          </Button>
        </div>
        {problem ? (
          <p id={problemId} role="alert" className="m-0 text-label-sm text-error">
            {t(`daily.problem.${problem}`, { days: MAX_RANGE_DAYS })}
          </p>
        ) : null}
      </form>

      <RefreshFailed query={query} className="mb-md" />
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.data === undefined || isReadRefused(query.error) ? (
        <RetryableErrorAlert error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : query.data.length === 0 ? (
        <EmptyState icon="calendar_month" title={t('daily.emptyTitle')} />
      ) : (
        <DataTable
          label={t('daily.title')}
          headers={[
            t('daily.headers.date'),
            t('daily.headers.metric'),
            t('daily.headers.events'),
            t('daily.headers.sum'),
          ]}
        >
          {newestDayFirst(query.data).map((row) => (
            <tr key={`${row.date}-${row.metricType}`} className="border-t border-outline-variant/30">
              <Td>
                <span className="whitespace-nowrap">{formatUtcDay(row.date)}</span>
              </Td>
              <Td>
                <MetricLabel type={row.metricType} />
              </Td>
              <Td>{formatNumber(row.eventCount)}</Td>
              <Td>{formatNumber(row.sumValue)}</Td>
            </tr>
          ))}
        </DataTable>
      )}

      <h3 className="mb-sm mt-lg text-body-md font-semibold text-on-surface">{t('refunds.title')}</h3>
      <RefreshFailed query={refunds} className="mb-md" />
      {refunds.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : refunds.data === undefined || isReadRefused(refunds.error) ? (
        <RetryableErrorAlert error={refunds.error} onRetry={refunds.refetch} retrying={refunds.isFetching} />
      ) : refunds.data.length === 0 ? (
        <p className="m-0 text-body-md text-on-surface-variant">{t('refunds.empty')}</p>
      ) : (
        <DataTable
          label={t('refunds.title')}
          headers={[
            t('daily.headers.date'),
            t('refunds.headers.penaltyRefunds'),
            t('refunds.headers.penaltyRefundPoints'),
            t('refunds.headers.rewardReversals'),
            t('refunds.headers.rewardReversalPoints'),
          ]}
        >
          {newestDayFirst(refunds.data).map((row) => (
            <tr key={row.date} className="border-t border-outline-variant/30">
              <Td>
                <span className="whitespace-nowrap">{formatUtcDay(row.date)}</span>
              </Td>
              <Td>{formatNumber(row.penaltyRefunds)}</Td>
              <Td>{formatNumber(row.penaltyRefundPoints)}</Td>
              <Td>{formatNumber(row.rewardReversals)}</Td>
              <Td>{formatNumber(row.rewardReversalPoints)}</Td>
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
      <RefreshFailed query={query} className="mb-md" />
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.data === undefined || isReadRefused(query.error) ? (
        <RetryableErrorAlert error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : query.data.length === 0 ? (
        <EmptyState icon="filter_alt" title={t('parking.emptyTitle')} />
      ) : (
        <DataTable
          label={t('parking.title')}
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
      <RefreshFailed query={query} className="mb-md" />
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.data === undefined || isReadRefused(query.error) ? (
        <RetryableErrorAlert error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : query.data.length === 0 ? (
        <EmptyState icon="analytics" title={t('metrics.emptyTitle')} />
      ) : (
        <DataTable
          label={t('metrics.title')}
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
        <Icon name="info" className="text-[1rem] leading-none" />
        {t('userLookup.info')}
      </p>
      <form onSubmit={onSubmit}>
        <fieldset disabled={query.isFetching} className="m-0 flex min-w-0 flex-col gap-sm border-0 p-0">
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

      <RefreshFailed query={query} className="mt-sm" />
      {lookupUserId === null ? null : query.isPending ? (
        <div className="mt-sm">
          <LoadingState label={t('common:actions.loading')} />
        </div>
      ) : query.data === undefined || isReadRefused(query.error) ? (
        <div className="mt-sm">
          <RetryableErrorAlert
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
            label={t('userLookup.title')}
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

/** The newest day first; the server sends the oldest first. */
function newestDayFirst<T extends { date: string; metricType?: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    a.date === b.date ? (a.metricType ?? '').localeCompare(b.metricType ?? '') : a.date < b.date ? 1 : -1,
  );
}

/* ------------------------------------------------------------------------- */
/* Table primitives                                                           */
/* ------------------------------------------------------------------------- */

/** Scrolls sideways on a phone and holds no link, so it takes the focus and the arrow keys itself. */
function DataTable({ label, headers, children }: { label: string; headers: string[]; children: ReactNode }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
    >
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
        className="text-[1rem] leading-none text-on-surface-variant"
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
