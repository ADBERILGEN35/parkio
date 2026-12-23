import { Icon, MetricCard, SoftBadge } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/auth/store';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { useMyProfileQuery, useMyStatsQuery } from '@/data/hooks/useMeQueries';
import { enumLabel, formatNumber } from '@/lib/format';
import { accountStatusTone, trustBandTone } from './accountVisuals';

const IMPACT_TILES = [
  { labelKey: 'impact.totalPoints', icon: 'stars' },
  { labelKey: 'impact.currentLevel', icon: 'military_tech' },
  { labelKey: 'impact.trustScore', icon: 'verified_user' },
  { labelKey: 'impact.trustBand', icon: 'shield' },
] as const;

/**
 * Impact-first hero for `/profile`: identity plus the four read-only stat metrics.
 */
export function ImpactHero() {
  const { t, i18n } = useTranslation(['settings', 'common']);
  const profile = useMyProfileQuery();
  const stats = useMyStatsQuery();

  const sessionUser = useAuthStore((s) => s.user);
  const roles = useAuthStore((s) => s.roles);
  const status = useAuthStore((s) => s.status);

  const displayName = profile.data?.displayName?.trim() || null;
  const email = profile.data?.email ?? sessionUser?.email ?? null;
  const heading = displayName ?? email ?? t('profile.yourProfile');
  const city = profile.data?.city?.trim() || null;
  // The first code point, not UTF-16 unit, so an emoji stays whole; Turkish upper-cases "i" to "İ".
  const [first = '?'] = Array.from(displayName ?? email ?? '?');
  const initial = first.toLocaleUpperCase(i18n.language);

  return (
    <section className="flex min-w-0 flex-col gap-lg rounded-2xl border border-outline-variant/20 bg-surface-container-lowest p-md shadow-soft sm:p-lg">
      <div className="flex min-w-0 items-start gap-md tight:flex-col">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-primary-container text-headline-md text-on-primary-container sm:h-16 sm:w-16">
          {initial}
        </span>
        <div className="min-w-0 flex-1 tight:w-full">
          <h2 className="m-0 break-words text-headline-md text-on-surface [overflow-wrap:anywhere]" title={heading}>
            {heading}
          </h2>
          {/* The city has a line of its own, kept free while the profile loads: arriving inside the
              badge row it made the row wrap on a phone and pushed the page down. */}
          {city || profile.isPending ? (
            <p className="m-0 mt-xs flex min-h-[1lh] min-w-0 items-center gap-xs text-body-md text-on-surface-variant">
              {city ? (
                <>
                  <Icon name="location_on" className="shrink-0 text-[1rem] leading-none" />
                  <span className="truncate">{city}</span>
                </>
              ) : null}
            </p>
          ) : null}
          <div className="mt-xs flex min-w-0 flex-wrap items-center gap-sm">
            {status ? (
              <SoftBadge tone={accountStatusTone(status)} icon="account_circle">
                {enumLabel(status, t)}
              </SoftBadge>
            ) : null}
            {roles.map((role) => (
              <SoftBadge key={role} tone="primary" icon="badge">
                {enumLabel(role, t)}
              </SoftBadge>
            ))}
          </div>
        </div>
      </div>

      {stats.isPending ? (
        // The four tiles at their final size, so nothing below moves when the numbers arrive.
        <div
          role="status"
          aria-label={t('impact.loading')}
          aria-busy="true"
          className="grid min-w-0 grid-cols-2 gap-sm tight:grid-cols-1 sm:gap-md lg:grid-cols-4"
        >
          {IMPACT_TILES.map(({ labelKey, icon }) => (
            <MetricCard
              key={labelKey}
              dense
              label={t(labelKey)}
              icon={icon}
              value={<span className="inline-block h-[0.9em] w-10 animate-pulse rounded bg-surface-container-high align-middle" />}
            />
          ))}
        </div>
      ) : stats.data === undefined ? (
        <FriendlyApiErrorMessage error={stats.error} onRetry={stats.refetch} retrying={stats.isFetching} />
      ) : (
        <div className="grid min-w-0 grid-cols-2 gap-sm tight:grid-cols-1 sm:gap-md lg:grid-cols-4">
          <MetricCard dense label={t('impact.totalPoints')} value={formatNumber(stats.data.totalPoints)} icon="stars" />
          <MetricCard dense label={t('impact.currentLevel')} value={stats.data.currentLevel} icon="military_tech" />
          <MetricCard dense label={t('impact.trustScore')} value={stats.data.trustScore} icon="verified_user" />
          <MetricCard
            dense
            label={t('impact.trustBand')}
            icon="shield"
            value={
              <SoftBadge tone={trustBandTone(stats.data.trustBand)}>
                {enumLabel(stats.data.trustBand, t)}
              </SoftBadge>
            }
          />
        </div>
      )}
    </section>
  );
}
