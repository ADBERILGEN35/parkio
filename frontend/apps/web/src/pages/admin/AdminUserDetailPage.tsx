import { isParkioApiError } from '@parkio/api-client';
import type { AdminRoleName } from '@parkio/types';
import { hasSuperAdminRole, isErasureLockedUserStatus } from '@parkio/types';
import { Button, Card, EmptyState, LoadingState, PageShell, SoftBadge } from '@parkio/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { useAccountMutation } from '@/data/hooks/useAccountMutation';
import { adminKeys } from '@/data/keys';
import { withRetryWait } from '@/i18n/map-api-error';
import { formatInstant, formatInstantWithSeconds } from '@/lib/format';
import { isValidRouteParameter } from '@/routing/route-manifest';
import { showSuccess } from '@/lib/toast';
import { useLateFailure } from '@/lib/useLateFailure';
import { AdminConfirmDialog } from './AdminConfirmDialog';
import { AuditEventDetails } from './AuditEventDetails';
import { RefreshFailed } from './RefreshFailed';
import { auditActionLabel, auditResultLabel, auditRoleLabel, isReadRefused, usersListSearch } from './adminPageHelpers';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';

type PendingAction =
  | { type: 'suspend' }
  | { type: 'reactivate' }
  | { type: 'revoke-sessions' }
  | { type: 'resend' }
  | { type: 'revoke-session'; sessionId: string }
  | { type: 'role'; role: AdminRoleName; action: 'GRANT' | 'REVOKE' };

export function AdminUserDetailPage() {
  const { id = '' } = useParams();
  // The browser's Back menu can lead from one account straight to another: that one starts afresh. An open dialog,
  // or its reason, would act on the wrong account.
  return <AdminUserDetail key={id} id={id} />;
}

function AdminUserDetail({ id }: { id: string }) {
  const { adminApi } = useParkioSdk();
  const { t } = useTranslation('admin');
  // A malformed id can never name an account: no request, no retry that cannot work (VWB-02).
  const idValid = isValidRouteParameter('uuid', id);
  const backToUsers = usersListSearch(useLocation().state);
  const roles = useAuthStore((s) => s.roles);
  const signedInUserId = useAuthStore((s) => s.user?.id);
  const isSuper = hasSuperAdminRole(roles);
  const qc = useQueryClient();
  const [pending, setPending] = useState<PendingAction | null>(null);
  // A refusal that means the account changed meanwhile; shown above the refreshed account.
  const [refusal, setRefusal] = useState<unknown>(null);
  // The dialog gives focus back to its opener, which the refetch may replace ("Suspend" becomes
  // "Reactivate"): the keyboard goes to the refusal instead. Its alert role announces it.
  const refusalRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal) refusalRef.current?.focus();
  }, [refusal]);

  const detail = useQuery({
    queryKey: adminKeys.userDetail(id),
    queryFn: () => adminApi.getUser(id),
    enabled: idValid,
  });

  // A message names the account: by the time it comes, another one may be on the screen.
  const about = detail.data?.user.email ?? id;
  const tellLate = useLateFailure();
  const mutate = useAccountMutation(adminKeys.all, {
    mutationFn: async (reason: string) => {
      if (!pending) return;
      switch (pending.type) {
        case 'suspend':
          await adminApi.suspendUser(id, { reason });
          break;
        case 'reactivate':
          await adminApi.reactivateUser(id, { reason });
          break;
        case 'revoke-sessions':
          await adminApi.revokeAllSessions(id, { reason });
          break;
        case 'resend':
          await adminApi.resendVerification(id, { reason });
          break;
        case 'revoke-session':
          await adminApi.revokeSession(id, pending.sessionId, { reason });
          break;
        case 'role':
          // Protocol enum values GRANT/REVOKE stay as API contract — not translated.
          await adminApi.changeRole(id, { role: pending.role, action: pending.action, reason });
          break;
      }
    },
    onSuccess: async () => {
      showSuccess(`${about}: ${t('users.toast.actionCompleted')}`);
      setPending(null);
      // The account's row in the users list, the counts and the audit trail changed too.
      await qc.invalidateQueries({ queryKey: adminKeys.all });
    },
    onError: async (error) => {
      // Shown, and announced, by the alert in the dialog or above the account while that is on the page.
      tellLate(error, { about, failed: t('users.toast.actionNotDone'), check: [adminKeys.all] });
      // The account (or the admin's rights) changed meanwhile, e.g. in another tab: auth-service
      // says so with 400 INVALID_ADMIN_ACTION ("already suspended", "being deleted", ...) or with
      // 403 / 404 / 409. Close the dialog and show the account as it is now, with the refusal
      // above it. Anything else (a validation error, a rate limit, offline) stays in the dialog
      // with the typed reason.
      if (
        isParkioApiError(error) &&
        (error.code === 'INVALID_ADMIN_ACTION' || [403, 404, 409].includes(error.status))
      ) {
        setRefusal(error);
        setPending(null);
        await qc.invalidateQueries({ queryKey: adminKeys.userDetail(id) });
      }
    },
  });

  /** A new action starts without the last one's failure. */
  const openAction = (action: PendingAction) => {
    mutate.reset();
    setRefusal(null);
    setPending(action);
  };

  if (!idValid) {
    return (
      <PageShell title={t('users.detail.title')}>
        <div className="flex flex-col items-start gap-md" data-testid="admin-user-invalid-id">
          <EmptyState
            icon="search_off"
            title={t('users.detail.invalidIdTitle')}
            description={t('users.detail.invalidIdDescription')}
          />
          <Link to={{ pathname: '/admin/users', search: backToUsers }} className="text-primary underline">
            {t('users.detail.backToUsers')}
          </Link>
        </div>
      </PageShell>
    );
  }

  if (detail.isPending) {
    return (
      <PageShell title={t('users.detail.title')}>
        <LoadingState label={t('common:actions.loading')} />
      </PageShell>
    );
  }
  if (detail.data === undefined || isReadRefused(detail.error)) {
    // The dialog goes with the account: it must not come back, empty, once a retry works.
    if (pending !== null) setPending(null);
    return (
      <PageShell title={t('users.detail.title')}>
        <div className="flex flex-col items-start gap-md">
          <RetryableErrorAlert error={detail.error} onRetry={detail.refetch} retrying={detail.isFetching} />
          {/* An unknown or erased account id (audit rows link every actor) is a dead end otherwise. */}
          <Link to={{ pathname: '/admin/users', search: backToUsers }} className="text-primary underline">
            {t('users.detail.backToUsers')}
          </Link>
        </div>
      </PageShell>
    );
  }

  const user = detail.data.user;
  // auth-service refuses everything but taking access away for these accounts.
  const erasureLocked = isErasureLockedUserStatus(user.status);
  // Suspending the signed-in account or changing its roles would lock this admin out, with no way
  // back from the panel.
  const ownAccount = signedInUserId === user.id;
  // auth-service refuses every action of a plain admin on a super admin's account.
  const superAdminOnly = hasSuperAdminRole(user.roles) && !isSuper;
  const dialogCopy = ((): { title: string; description: ReactNode; confirmLabel: string } => {
    switch (pending?.type) {
      case 'suspend':
        return {
          title: t('users.suspend.confirmationTitle'),
          description: (
            <p className="m-0">
              {t('users.suspend.confirmationDescription', { email: user.email })}
            </p>
          ),
          confirmLabel: t('users.suspend.confirmLabel'),
        };
      case 'reactivate':
        return {
          title: t('users.reactivate.confirmationTitle'),
          description: (
            <p className="m-0">
              {t('users.reactivate.confirmationDescription', { email: user.email })}
            </p>
          ),
          confirmLabel: t('users.reactivate.confirmLabel'),
        };
      case 'revoke-sessions':
        return {
          title: t('users.revokeSessions.confirmationTitle'),
          description: <p className="m-0">{t('users.revokeSessions.confirmationDescription')}</p>,
          confirmLabel: t('users.revokeSessions.confirmLabel'),
        };
      case 'resend':
        return {
          title: t('users.resendVerification.confirmationTitle'),
          description: <p className="m-0">{t('users.resendVerification.confirmationDescription')}</p>,
          confirmLabel: t('users.resendVerification.confirmLabel'),
        };
      case 'revoke-session':
        return {
          title: t('users.revokeSession.confirmationTitle'),
          description: <p className="m-0">{t('users.revokeSession.confirmationDescription')}</p>,
          confirmLabel: t('users.revokeSession.confirmLabel'),
        };
      case 'role': {
        const displayRole = auditRoleLabel(t, pending.role);
        const actionVerb =
          pending.action === 'GRANT'
            ? t('users.roleChange.actionGrant')
            : t('users.roleChange.actionRevoke');
        return {
          title:
            pending.action === 'GRANT'
              ? t('users.roleChange.grantTitle', { role: displayRole })
              : t('users.roleChange.revokeTitle', { role: displayRole }),
          description: (
            <p className="m-0">
              {t('users.roleChange.description', {
                action: actionVerb,
                role: displayRole,
                email: user.email,
              })}
            </p>
          ),
          confirmLabel:
            pending.action === 'GRANT'
              ? t('users.roleChange.grantConfirmLabel')
              : t('users.roleChange.revokeConfirmLabel'),
        };
      }
      default:
        return { title: '', description: null, confirmLabel: t('common.confirm') };
    }
  })();

  return (
    <PageShell title={user.email}>
      <p className="mb-lg mt-0 font-mono text-body-md text-on-surface-variant">
        <Link to={{ pathname: '/admin/users', search: backToUsers }} className="text-primary underline">
          {t('users.detail.breadcrumbUsers')}
        </Link>{' '}
        / {user.id}
      </p>
      <div className="flex flex-col gap-lg">
        {refusal ? (
          <div ref={refusalRef} tabIndex={-1} className="flex flex-col gap-xs rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <FriendlyApiErrorMessage error={refusal} fallback={t('users.toast.actionFailed')} />
            {detail.isError ? null : (
              <p className="m-0 text-label-sm text-on-surface-variant">{t('users.detail.refusedRefreshed')}</p>
            )}
          </div>
        ) : null}
        <RefreshFailed query={detail} />
        <Card title={t('users.detail.overview')}>
          <dl className="grid grid-cols-1 gap-sm sm:grid-cols-2">
            <div>
              <dt className="text-label-md text-on-surface-variant">{t('users.detail.status')}</dt>
              <dd className="m-0 mt-xs">
                <SoftBadge tone={user.status === 'ACTIVE' ? 'success' : 'warning'}>
                  {t(`status.${user.status}`)}
                </SoftBadge>
              </dd>
            </div>
            <div>
              <dt className="text-label-md text-on-surface-variant">{t('users.detail.emailVerified')}</dt>
              <dd className="m-0 mt-xs">{user.emailVerified ? t('common.yes') : t('common.no')}</dd>
            </div>
            <div>
              <dt className="text-label-md text-on-surface-variant">{t('users.detail.registered')}</dt>
              <dd className="m-0 mt-xs">{formatInstant(user.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-label-md text-on-surface-variant">{t('users.detail.activeSessions')}</dt>
              <dd className="m-0 mt-xs">{user.activeSessionCount}</dd>
            </div>
          </dl>
          {superAdminOnly ? (
            <p className="mt-md mb-0 text-body-md text-on-surface-variant">
              {t('users.detail.superAdminOnlyNote')}
            </p>
          ) : erasureLocked ? (
            <p className="mt-md mb-0 text-body-md text-on-surface-variant">
              {t('users.detail.erasureLockedNote')}
            </p>
          ) : null}
          {ownAccount ? (
            <p className="mt-md mb-0 text-body-md text-on-surface-variant">
              {t('users.detail.ownAccountNote')}
            </p>
          ) : null}
          {superAdminOnly ? null : (
            <div className="mt-md flex flex-wrap gap-sm">
              {!erasureLocked && !ownAccount && user.status !== 'SUSPENDED' ? (
                <Button type="button" onClick={() => openAction({ type: 'suspend' })}>
                  {t('users.suspend.button')}
                </Button>
              ) : null}
              {!erasureLocked && user.status === 'SUSPENDED' ? (
                <Button type="button" onClick={() => openAction({ type: 'reactivate' })}>
                  {t('users.reactivate.button')}
                </Button>
              ) : null}
              <Button type="button" variant="secondary" onClick={() => openAction({ type: 'revoke-sessions' })}>
                {t('users.revokeSessions.button')}
              </Button>
              {!user.emailVerified && !erasureLocked ? (
                <Button type="button" variant="ghost" onClick={() => openAction({ type: 'resend' })}>
                  {t('users.resendVerification.button')}
                </Button>
              ) : null}
            </div>
          )}
        </Card>

        <Card title={t('users.detail.rolesTitle')}>
          <div className="flex flex-wrap gap-xs">
            {user.roles.map((role) => (
              <SoftBadge key={role} tone="primary">
                {auditRoleLabel(t, role)}
              </SoftBadge>
            ))}
          </div>
          {ownAccount ? (
            <p className="mt-md mb-0 text-label-md text-on-surface-variant">
              {t('users.detail.ownAccountNote')}
            </p>
          ) : null}
          <div className="mt-md flex flex-wrap gap-sm">
            {(ownAccount || superAdminOnly ? [] : (['MODERATOR', 'ADMIN', 'SUPER_ADMIN'] as AdminRoleName[])).map((role) => {
              const held = user.roles.includes(role);
              if (erasureLocked && !held) return null;
              const locked = (role === 'ADMIN' || role === 'SUPER_ADMIN') && !isSuper;
              const label = auditRoleLabel(t, role);
              return (
                <Button
                  key={role}
                  type="button"
                  variant="ghost"
                  disabled={locked}
                  onClick={() =>
                    openAction({ type: 'role', role, action: held ? 'REVOKE' : 'GRANT' })
                  }
                >
                  {held
                    ? t('users.roleChange.revokeButton', { role: label })
                    : t('users.roleChange.grantButton', { role: label })}
                </Button>
              );
            })}
          </div>
          {!isSuper && !superAdminOnly ? (
            <p className="mt-sm mb-0 text-body-md text-on-surface-variant">
              {t('users.detail.rolesSuperAdminRequired')}
            </p>
          ) : null}
        </Card>

        <Card title={t('users.detail.sessionsTitle')}>
          {detail.data.sessions.length === 0 ? (
            <EmptyState
              title={t('users.detail.sessionsEmptyTitle')}
              description={t('users.detail.sessionsEmptyDescription')}
            />
          ) : (
            <ul className="m-0 list-none space-y-sm p-0">
              {detail.data.sessions.map((session) => (
                <li
                  key={session.sessionId}
                  className="flex flex-wrap items-center justify-between gap-sm rounded-md border border-outline-variant/40 px-sm py-sm"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-body-md">{session.sessionId}</div>
                    <div className="text-body-md text-on-surface-variant">
                      {session.revoked
                        ? t('users.detail.sessionRevoked', {
                            reason: session.revokedReason ?? t('common.na'),
                          })
                        : t('users.detail.sessionActive')}{' '}
                      ·{' '}
                      {t('users.detail.sessionExpires', {
                        expiresAt: formatInstant(session.expiresAt),
                      })}
                    </div>
                  </div>
                  {!session.revoked && !superAdminOnly ? (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => openAction({ type: 'revoke-session', sessionId: session.sessionId })}
                    >
                      {t('users.revokeSession.button')}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={t('users.detail.auditTitle')}>
          {detail.data.recentAuditEvents.length === 0 ? (
            <EmptyState
              title={t('users.detail.auditEmptyTitle')}
              description={t('users.detail.auditEmptyDescription')}
            />
          ) : (
            <ul className="m-0 list-none space-y-sm p-0">
              {detail.data.recentAuditEvents.map((event) => (
                <li key={event.id} className="break-words border-b border-outline-variant/30 py-sm text-body-md">
                  <div className="font-semibold">{auditActionLabel(t, event.actionType)}</div>
                  <div className="text-on-surface-variant">
                    {formatInstantWithSeconds(event.occurredAt)} · {auditResultLabel(t, event.result)}
                    {event.reason ? ` · ${event.reason}` : ''}
                  </div>
                  <AuditEventDetails event={event} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <AdminConfirmDialog
        // One dialog per action: an action never inherits the reason typed for another one.
        key={pending ? JSON.stringify(pending) : 'closed'}
        open={pending != null}
        title={dialogCopy.title}
        description={dialogCopy.description}
        confirmLabel={dialogCopy.confirmLabel}
        busy={mutate.isPending}
        error={
          mutate.isError ? (
            <FriendlyApiErrorMessage
              error={mutate.error}
              mapper={(error) =>
                // One verification mail per address and cooldown: say when the next one can go out.
                pending?.type === 'resend' && error.code === 'RATE_LIMITED'
                  ? withRetryWait(t('users.resendVerification.tooSoon'), error, t)
                  : null
              }
              fallback={t('users.toast.actionFailed')}
            />
          ) : undefined
        }
        onCancel={() => setPending(null)}
        onConfirm={(reason) => mutate.mutate(reason)}
      />
    </PageShell>
  );
}
