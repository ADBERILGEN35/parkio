import type {
  GamificationAccessPolicy,
  LevelRule,
  LevelStanding,
  PointTransactionEntry,
} from '@parkio/types';
import {
  Card,
  EmptyState,
  Icon,
  LoadingState,
  MetricCard,
  SoftBadge,
  Surface,
  cn,
} from '@parkio/ui';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { gamificationKeys } from '@/data/keys';
import { enumLabel, formatNumber, formatRelativeAgo } from '@/lib/format';

/**
 * Your Impact (`/gamification`, labelled "Impact" in the nav). A user-facing
 * impact/rewards view — a level/points hero, what earns points, recent activity, current
 * benefits and a level roadmap — composed of independent read-only queries via
 * `gamificationApi` (one key per endpoint). Uses existing fields only: no
 * streaks, achievements, heatmaps, rewards or level names are invented.
 */
export function GamificationPage() {
  const { t } = useTranslation('parking');
  return (
    <div className="mx-auto w-full max-w-5xl px-md py-lg text-on-background md:px-xl">
      <header className="mb-lg">
        <p className="m-0 flex items-center gap-xs text-label-md font-semibold uppercase tracking-wider text-primary">
          <Icon name="auto_awesome" className="text-[1rem] leading-none" />
          {t('gamification.eyebrow')}
        </p>
        <h1 className="m-0 mt-sm text-headline-lg-mobile text-on-surface md:text-headline-lg">
          {t('gamification.title')}
        </h1>
        <p className="m-0 mt-xs text-body-md text-on-surface-variant">
          {t('gamification.description')}
        </p>
      </header>

      <div className="flex flex-col gap-lg">
        <LevelHero />
        <EarnPointsCard />
        <div className="grid grid-cols-1 gap-lg lg:grid-cols-2 lg:items-start">
          <RecentActivityCard />
          <BenefitsCard />
        </div>
        <LevelsCard />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Hero                                                                       */
/* ------------------------------------------------------------------------- */

/** Level + progress hero, driven by `GET /gamification/me/level`. */
function LevelHero() {
  const { gamificationApi } = useParkioSdk();
  const { t } = useTranslation('parking');
  const query = useQuery({ queryKey: gamificationKeys.level(), queryFn: gamificationApi.getMyLevel });

  return (
    <Surface level="raised" className="rounded-3xl p-lg">
      {query.isPending ? (
        <LoadingState label={t('gamification.loadingProgress')} />
      ) : query.data === undefined ? (
        <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : (
        <LevelHeroContent level={query.data} />
      )}
    </Surface>
  );
}

function LevelHeroContent({ level }: { level: LevelStanding }) {
  const { t } = useTranslation('parking');
  const atMax = level.nextLevelMinPoints === null || level.pointsToNextLevel === null;

  // Progress within the current level band (clamped 0–100).
  const span = atMax ? 0 : (level.nextLevelMinPoints as number) - level.currentLevelMinPoints;
  const earnedInBand = level.totalPoints - level.currentLevelMinPoints;
  const pct = atMax || span <= 0 ? 100 : Math.min(100, Math.max(0, (earnedInBand / span) * 100));

  return (
    <div className="flex flex-col gap-lg">
      <div className="flex flex-wrap items-center gap-md">
        <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-primary-container text-headline-md text-on-primary-container">
          {level.currentLevel}
        </span>
        {/* At least 10rem wide, so on a phone the badge moves to its own line instead of squeezing this one word per line (E2E-WE-37). */}
        <div className="min-w-[10rem] flex-1 tight:min-w-full">
          <p className="m-0 text-label-sm uppercase tracking-wider text-on-surface-variant">
            {t('gamification.currentLevelLabel')}
          </p>
          <h2 className="m-0 text-headline-md text-on-surface">
            {t('gamification.levelNumber', { level: level.currentLevel })}
          </h2>
          <p className="m-0 mt-xs text-body-md text-on-surface-variant">
            {t('gamification.totalPointsValue', {
              count: level.totalPoints,
              points: formatNumber(level.totalPoints),
            })}
          </p>
        </div>
        {atMax ? (
          <SoftBadge tone="success" icon="workspace_premium">
            {t('gamification.maxLevelReached')}
          </SoftBadge>
        ) : (
          <SoftBadge tone="primary" icon="trending_up">
            {t('gamification.ptsToLevel', {
              points: formatNumber(level.pointsToNextLevel as number),
              level: level.currentLevel + 1,
            })}
          </SoftBadge>
        )}
      </div>

      <div className="grid min-w-0 grid-cols-2 gap-sm tight:grid-cols-1 sm:grid-cols-3 sm:gap-md">
        <MetricCard
          dense
          label={t('gamification.totalPoints')}
          value={formatNumber(level.totalPoints)}
          icon="stars"
        />
        <MetricCard
          dense
          label={t('gamification.currentLevelLabel')}
          value={level.currentLevel}
          icon="military_tech"
        />
        <MetricCard
          dense
          // The full row on a phone: the longest label is cut in half a row.
          className="col-span-2 tight:col-span-1 sm:col-span-1"
          label={atMax ? t('gamification.status') : t('gamification.pointsToNext')}
          value={atMax ? t('gamification.topLevel') : formatNumber(level.pointsToNextLevel as number)}
          icon={atMax ? 'workspace_premium' : 'flag'}
        />
      </div>

      <div>
        <div className="flex items-center justify-between text-label-sm text-on-surface-variant">
          <span>{t('gamification.levelNumber', { level: level.currentLevel })}</span>
          <span>
            {atMax
              ? t('gamification.topLevel')
              : t('gamification.levelNumber', { level: level.currentLevel + 1 })}
          </span>
        </div>
        <div
          className="mt-xs h-2 w-full overflow-hidden rounded-full bg-surface-container-high"
          role="progressbar"
          aria-label={t('gamification.levelProgressAria')}
          aria-valuenow={Math.round(pct)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
        </div>
        <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
          {atMax
            ? t('gamification.atHighestLevel')
            : t('gamification.pointsTowardNext', {
                current: formatNumber(level.totalPoints),
                next: formatNumber(level.nextLevelMinPoints as number),
              })}
        </p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* What earns points                                                         */
/* ------------------------------------------------------------------------- */

/** The rewards that gamification-service seeds (`V4__create_reward_rules.sql`); no endpoint lists them. */
const REWARDS = [
  { action: 'gamification.earn.share', points: 5 },
  { action: 'gamification.earn.verified', points: 20 },
  { action: 'gamification.earn.verify', points: 5 },
  { action: 'gamification.earn.taken', points: 30 },
  { action: 'gamification.earn.take', points: 10 },
] as const;

function EarnPointsCard() {
  const { t } = useTranslation('parking');
  return (
    <Card title={t('gamification.earnTitle')}>
      <ul className="m-0 grid list-none grid-cols-1 gap-sm p-0 md:grid-cols-2">
        {REWARDS.map(({ action, points }) => (
          <li
            key={action}
            className="flex items-center justify-between gap-sm tight:flex-col tight:items-start rounded-xl border border-outline-variant/40 bg-surface-container-low p-md"
          >
            <span className="min-w-0 text-body-md text-on-surface">{t(action)}</span>
            <SoftBadge tone="success">+{points}</SoftBadge>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/* ------------------------------------------------------------------------- */
/* Recent activity                                                           */
/* ------------------------------------------------------------------------- */

/** Recent point history (`GET /gamification/me/points`). */
function RecentActivityCard() {
  const { gamificationApi } = useParkioSdk();
  const { t } = useTranslation('parking');
  const query = useQuery({ queryKey: gamificationKeys.points(), queryFn: gamificationApi.getMyPoints });

  return (
    <Card title={t('gamification.recentActivity')}>
      {query.isPending ? (
        <LoadingState label={t('gamification.loading')} />
      ) : query.data === undefined ? (
        <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : query.data.recentTransactions.length === 0 ? (
        <EmptyState
          icon="receipt_long"
          title={t('gamification.emptyActivityTitle')}
          description={t('gamification.emptyActivityDescription')}
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-sm p-0">
          {query.data.recentTransactions.map((entry, index) => (
            <TransactionItem key={index} entry={entry} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function TransactionItem({ entry }: { entry: PointTransactionEntry }) {
  const { t } = useTranslation(['parking', 'common']);
  const earned = entry.direction === 'EARNED';
  // A deduction of nothing is neither a gain nor a penalty: a plain "0", not a red "−0".
  const zero = entry.points === 0;
  // A refund keeps the source of what it undoes, with the opposite direction: say what it does.
  const refund =
    entry.refund === true
      ? t(earned ? 'gamification.penaltyRefunded' : 'gamification.rewardReversed')
      : null;
  return (
    <li className="flex items-center justify-between gap-sm tight:flex-col tight:items-start rounded-xl border border-outline-variant/40 bg-surface-container-low p-md">
      <div className="flex min-w-0 items-center gap-sm tight:flex-col tight:items-start">
        <span
          className={cn(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-full',
            zero
              ? 'bg-on-surface-variant/10 text-on-surface-variant'
              : earned
                ? 'bg-secondary/10 text-secondary'
                : 'bg-error/10 text-error',
          )}
        >
          <Icon
            name={zero ? 'radio_button_unchecked' : earned ? 'add_circle' : 'remove_circle'}
            className="text-[1.25rem] leading-none"
          />
        </span>
        <div className="min-w-0">
          <p className="m-0 text-body-md text-on-surface">
            {enumLabel(entry.sourceType, t, ['pointSource'])}
          </p>
          <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
            {refund ? `${refund} · ` : null}
            {formatRelativeAgo(entry.createdAt)}
            {entry.relatedSpotId ? (
              <>
                {' · '}
                {/* Underlined, not only coloured: it sits inside a line of text (WCAG 1.4.1, CL-F30). */}
                <Link to={`/spots/${entry.relatedSpotId}`} className="text-primary underline underline-offset-2">
                  {t('gamification.viewSpot')}
                </Link>
              </>
            ) : null}
          </p>
        </div>
      </div>
      <SoftBadge tone={zero ? 'neutral' : earned ? 'success' : 'danger'}>
        {zero ? '' : earned ? '+' : '−'}
        {formatNumber(entry.points)}
      </SoftBadge>
    </li>
  );
}

/* ------------------------------------------------------------------------- */
/* Current benefits                                                          */
/* ------------------------------------------------------------------------- */

/** Level-based perks (`GET /gamification/me/access-policy`), presented as benefits. */
function BenefitsCard() {
  const { gamificationApi } = useParkioSdk();
  const { t } = useTranslation('parking');
  const query = useQuery({
    queryKey: gamificationKeys.accessPolicy(),
    queryFn: gamificationApi.getMyAccessPolicy,
  });

  return (
    <Card title={t('gamification.currentBenefits')}>
      {query.isPending ? (
        <LoadingState label={t('gamification.loading')} />
      ) : query.data === undefined ? (
        <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : (
        <BenefitsContent policy={query.data} />
      )}
    </Card>
  );
}

function BenefitsContent({ policy }: { policy: GamificationAccessPolicy }) {
  const { t } = useTranslation('parking');
  return (
    <div className="flex flex-col gap-md">
      <p className="m-0 text-body-md text-on-surface-variant">
        {t('gamification.benefitsIntro', { level: policy.currentLevel })}
      </p>
      <LevelLimitsNote />
      <dl className="m-0 grid grid-cols-1 gap-sm sm:grid-cols-3">
        <BenefitStat
          label={t('gamification.searchRadius')}
          value={t('gamification.radiusMeters', { meters: formatNumber(policy.searchRadiusMeters) })}
          icon="my_location"
        />
        <BenefitStat
          label={t('gamification.resultsPerSearch')}
          value={formatNumber(policy.resultLimit)}
          icon="format_list_numbered"
        />
        <BenefitStat
          label={t('gamification.dailyViews')}
          value={formatNumber(policy.dailyViewLimit)}
          icon="visibility"
        />
      </dl>
      <div className="flex flex-wrap gap-sm">
        <SoftBadge
          tone={policy.verifiedSpotPriority ? 'success' : 'neutral'}
          icon={policy.verifiedSpotPriority ? 'verified' : 'lock'}
        >
          {t('gamification.verifiedSpotPriority')}
        </SoftBadge>
        <SoftBadge
          tone={policy.notificationPriority ? 'success' : 'neutral'}
          icon={policy.notificationPriority ? 'notifications_active' : 'lock'}
        >
          {t('gamification.notificationPriority')}
        </SoftBadge>
      </div>
    </div>
  );
}

/**
 * The access policy and the level rules are display-only today (#811): no service reads them, and
 * parking-service caps nearby and municipal searches the same way at every level. Shown wherever
 * the limits are listed, so the numbers never read as the caps a search actually applies.
 */
function LevelLimitsNote() {
  const { t } = useTranslation('parking');
  return (
    <p className="m-0 flex items-start gap-xs rounded-lg bg-surface-container-low px-sm py-xs text-label-sm text-on-surface-variant">
      <Icon name="info" className="mt-[2px] text-[1rem] leading-none text-primary" />
      <span>{t('gamification.limitsNotApplied')}</span>
    </p>
  );
}

function BenefitStat({ label, value, icon }: { label: string; value: string | number; icon: string }) {
  return (
    <div className="rounded-xl border border-outline-variant/40 bg-surface-container-low p-md">
      <dt className="m-0 flex items-center gap-xs text-label-sm text-on-surface-variant">
        <Icon name={icon} className="text-[0.875rem] leading-none" />
        {label}
      </dt>
      <dd className="m-0 mt-xs text-title-lg text-on-surface">{value}</dd>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Level roadmap                                                             */
/* ------------------------------------------------------------------------- */

/** Full level roadmap (`GET /gamification/levels`) with the current level highlighted. */
function LevelsCard() {
  const { gamificationApi } = useParkioSdk();
  const { t } = useTranslation('parking');
  const levels = useQuery({ queryKey: gamificationKeys.levels(), queryFn: gamificationApi.getLevels });
  const standing = useQuery({ queryKey: gamificationKeys.level(), queryFn: gamificationApi.getMyLevel });
  const currentLevel = standing.data?.currentLevel ?? null;

  return (
    <Card title={t('gamification.levelRoadmap')}>
      {levels.isPending ? (
        <LoadingState label={t('gamification.loading')} />
      ) : levels.data === undefined ? (
        <FriendlyApiErrorMessage error={levels.error} onRetry={levels.refetch} retrying={levels.isFetching} />
      ) : levels.data.length === 0 ? (
        <EmptyState icon="stairs" title={t('gamification.noLevelsDefined')} />
      ) : (
        <div className="flex flex-col gap-sm">
          <LevelLimitsNote />
          <ol className="m-0 flex list-none flex-col gap-sm p-0">
            {levels.data.map((rule) => (
              <LevelRuleItem
                key={rule.level}
                rule={rule}
                standingKnown={currentLevel !== null}
                current={currentLevel === rule.level}
                completed={currentLevel !== null && rule.level < currentLevel}
              />
            ))}
          </ol>
        </div>
      )}
    </Card>
  );
}

function LevelRuleItem({
  rule,
  standingKnown,
  current,
  completed,
}: {
  rule: LevelRule;
  /** False while the caller's level is loading or failed: then no level is called locked. */
  standingKnown: boolean;
  current: boolean;
  completed: boolean;
}) {
  const { t } = useTranslation('parking');
  // Future (locked) levels carry a lock; completed levels get a subtle tick.
  const locked = standingKnown && !current && !completed;
  const statusIcon = current ? 'military_tech' : completed ? 'check_circle' : locked ? 'lock' : 'stairs';
  const statusTone = current ? 'text-primary' : completed ? 'text-secondary' : 'text-on-surface-variant';

  return (
    <li
      className={cn(
        'rounded-xl border p-md transition-colors duration-std',
        current
          ? 'border-l-4 border-primary bg-primary/5'
          : completed
            ? 'border-outline-variant/40 bg-surface-container-low'
            : 'border-outline-variant/30 bg-surface-container-low',
      )}
    >
      <div className="flex items-center justify-between gap-sm tight:flex-col tight:items-start">
        <span className="flex items-center gap-sm text-body-md font-semibold text-on-surface tight:flex-wrap">
          <Icon name={statusIcon} className={cn('text-[1.125rem] leading-none', statusTone)} />
          {t('gamification.levelNumber', { level: rule.level })}
          {current ? (
            <SoftBadge tone="primary" icon="person">
              {t('gamification.you')}
            </SoftBadge>
          ) : locked ? (
            <SoftBadge tone="neutral" icon="lock">
              {t('gamification.locked')}
            </SoftBadge>
          ) : null}
        </span>
        <span className="text-label-sm text-on-surface-variant">
          {formatNumber(rule.minPoints)}
          {rule.maxPoints === null
            ? t('gamification.ptsPlus')
            : t('gamification.ptsRange', { max: formatNumber(rule.maxPoints) })}
        </span>
      </div>
      <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
        {t('gamification.ruleSummary', {
          radius: formatNumber(rule.searchRadiusMeters),
          results: formatNumber(rule.resultLimit),
          views: formatNumber(rule.dailyViewLimit),
        })}
        {rule.verifiedSpotPriority ? t('gamification.verifiedPrioritySuffix') : ''}
        {rule.notificationPriority ? t('gamification.notificationPrioritySuffix') : ''}
      </p>
    </li>
  );
}
