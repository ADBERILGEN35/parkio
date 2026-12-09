import { Button, Card, Icon, PageShell } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AUTH_LIFECYCLE_DESTINATIONS, getRoutePath } from '@/routing/route-manifest';

/**
 * A staff area refused for the signed-in role. It stands in for the application shell (which is
 * not mounted), so it brings its own `main` landmark and the ways out: back to the page the
 * visitor came from, and to the map, the signed-in home.
 */
export function AccessDeniedPage({ requirement }: { readonly requirement: 'privileged' | 'admin' }) {
  const { t } = useTranslation('common');
  const navigate = useNavigate();
  // The router's first entry has the key "default"; the tab may still hold an earlier page (the
  // refused address was typed or opened from a link), which the browser's Back reaches.
  const canGoBack = useLocation().key !== 'default' || window.history.length > 1;

  return (
    // Rendered inside the application shell's <main> (RoutePolicyBoundary): a second one would
    // nest landmarks.
    <div className="mx-auto w-full max-w-3xl p-md">
      <PageShell title={t('accessDenied.title')}>
        <Card title={t('accessDenied.forbidden')}>
          <p className="m-0">
            {requirement === 'admin'
              ? t('accessDenied.adminRequired')
              : t('accessDenied.privilegedRequired')}
          </p>
          <div className="mt-md flex flex-wrap items-center gap-sm">
            {canGoBack ? (
              <Button variant="secondary" onClick={() => navigate(-1)}>
                <Icon name="arrow_back" className="text-[16px] leading-none" />
                {t('actions.back')}
              </Button>
            ) : null}
            <Link
              to={getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.authenticatedDefault)}
              className="font-semibold text-primary hover:underline"
            >
              {t('accessDenied.goToMap')}
            </Link>
          </div>
        </Card>
      </PageShell>
    </div>
  );
}
