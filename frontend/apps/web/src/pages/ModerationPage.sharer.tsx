import {
  MODERATION_REASONS,
  hasAdminRole,
  type ModerationCase,
  type ModerationReason,
  type SharerCaseLink,
} from '@parkio/types';
import { Button, Icon, LoadingState } from '@parkio/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';
import { useAccountMutation } from '@/data/hooks/useAccountMutation';
import { moderationKeys } from '@/data/keys';
import { formatInstant } from '@/lib/format';
import { showSuccess } from '@/lib/toast';
import { useLateFailure } from '@/lib/useLateFailure';
import { AccountRef, isStaffReadUnavailable, ownCaseOf, reasonLabel } from './ModerationPage.reports';
import { AdminConfirmDialog } from './admin/AdminConfirmDialog';

const SELECT_CLASS =
  'w-full rounded-lg border border-control-border bg-surface px-md py-sm text-body-md text-on-surface shadow-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary';

/** Where the step from a spot to its sharer is taken: a case about the spot, or the review queue. */
export type SharerCaseOrigin = { caseId: string } | { spotId: string };

/** Asks for a case about the person who shared a spot. Only for an administrator, as in moderation-service. */
export function OpenSharerCaseButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation('moderation');
  const admin = hasAdminRole(useAuthStore((s) => s.roles));
  if (!admin) return null;
  return (
    <Button variant="secondary" className="self-start" onClick={onClick}>
      <Icon name="person_search" className="text-[1rem] leading-none" />
      {t('sharer.open')}
    </Button>
  );
}

/**
 * Asks why, opens the case about the person who shared the spot and shows it. An account has one open case
 * at most: when it already has one, that one is shown.
 */
export function SharerCaseDialog({
  from,
  about,
  onClose,
  onOpenCase,
}: {
  from: SharerCaseOrigin;
  /** What the page calls the spot, or the case about it. */
  about: string;
  onClose: () => void;
  onOpenCase: (caseId: string) => void;
}) {
  const { moderationApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  const queryClient = useQueryClient();
  const [reason, setReason] = useState<ModerationReason | ''>('');
  const tellLate = useLateFailure();
  const step = useAccountMutation(moderationKeys.sharerCasesRoot(), {
    mutationFn: (chosen: ModerationReason) => moderationApi.openSharerCase(from, { reason: chosen }),
    onSuccess: ({ moderationCase, isNew }) => {
      showSuccess(t(isNew ? 'sharer.opened' : 'sharer.alreadyOpen'));
      void queryClient.invalidateQueries({ queryKey: moderationKeys.casesRoot() });
      void queryClient.invalidateQueries({ queryKey: moderationKeys.sharerCasesRoot() });
      onClose();
      onOpenCase(moderationCase.id);
    },
    onError: (error) =>
      tellLate(error, {
        about,
        failed: t('sharer.notOpened'),
        check: [moderationKeys.casesRoot(), moderationKeys.sharerCasesRoot()],
      }),
  });

  return (
    <AdminConfirmDialog
      open
      title={t('sharer.confirmTitle')}
      description={t('sharer.confirmDescription')}
      confirmLabel={t('sharer.confirm')}
      reasonRequired={false}
      incomplete={reason === ''}
      busy={step.isPending}
      error={step.isError ? <FriendlyApiErrorMessage error={step.error} /> : null}
      onCancel={onClose}
      onConfirm={() => {
        if (reason !== '') step.mutate(reason);
      }}
    >
      <label className="flex flex-col gap-xs text-label-md font-semibold text-on-surface">
        {t('sharer.reason')}
        <select
          value={reason}
          onChange={(event) => setReason(event.target.value as ModerationReason | '')}
          disabled={step.isPending}
          className={SELECT_CLASS}
        >
          <option value="">{t('sharer.selectReason')}</option>
          {MODERATION_REASONS.map((value) => (
            <option key={value} value={value}>
              {reasonLabel(t, value)}
            </option>
          ))}
        </select>
      </label>
    </AdminConfirmDialog>
  );
}

/**
 * What ties a case about a spot to the cases about the person who shared it, from either side; on the
 * spot's side also the way to open one. It names the administrator who took each step, never the sharer:
 * whose account it is stands in the case about them.
 */
export function SharerCasesSection({
  moderationCase,
  onAsk,
  onOpenCase,
}: {
  moderationCase: ModerationCase;
  onAsk: () => void;
  onOpenCase: (caseId: string) => void;
}) {
  const { moderationApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  const headingId = useId();
  const aboutAccount = moderationCase.targetType === 'USER';
  const query = useQuery({
    queryKey: moderationKeys.sharerCases(moderationCase.id),
    queryFn: ({ signal }) => moderationApi.getSharerCaseLinks(moderationCase.id, { signal }),
    retry: false,
  });
  const links = query.data ?? [];

  if (query.isError && (isStaffReadUnavailable(query.error) || ownCaseOf(query.error))) return null;
  // Most cases about an account come from reports about it: then there is nothing to say.
  if (aboutAccount && links.length === 0 && !query.isError) return null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-sm">
      <h3 id={headingId} className="m-0 text-body-md font-semibold text-on-surface">
        {t(aboutAccount ? 'sharer.originTitle' : 'sharer.title')}
      </h3>
      {aboutAccount ? null : (
        <p className="m-0 text-label-sm text-on-surface-variant">{t('sharer.description')}</p>
      )}
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.isError && query.data === undefined ? (
        <RetryableErrorAlert error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : null}
      {links.length > 0 ? (
        <ul aria-labelledby={headingId} className="m-0 flex list-none flex-col gap-sm p-0">
          {links.map((link) => (
            <li
              key={`${link.caseId}/${link.parkingSpotId}`}
              className="flex flex-col items-start gap-xs rounded-lg bg-surface-container-low p-sm"
            >
              <p className="m-0 text-label-sm text-on-surface-variant">
                <span className="font-semibold text-on-surface">{reasonLabel(t, link.reason)}</span> ·{' '}
                {formatInstant(link.openedAt)} · {t('sharer.openedBy')} <AccountRef userId={link.openedBy} />
              </p>
              <OtherSide link={link} aboutAccount={aboutAccount} onOpenCase={onOpenCase} />
            </li>
          ))}
        </ul>
      ) : null}
      {aboutAccount ? null : <OpenSharerCaseButton onClick={onAsk} />}
    </section>
  );
}

/** The way to the other case of a link, or to the spot when the step was taken in the review queue. */
function OtherSide({
  link,
  aboutAccount,
  onOpenCase,
}: {
  link: SharerCaseLink;
  aboutAccount: boolean;
  onOpenCase: (caseId: string) => void;
}) {
  const { t } = useTranslation('moderation');
  const other = aboutAccount ? link.originCaseId : link.caseId;
  if (other === null) {
    return (
      <Link to={`/spots/${link.parkingSpotId}`} className="text-label-md text-primary hover:underline">
        {t('sharer.showSpot')}
      </Link>
    );
  }
  return (
    <Button variant="ghost" onClick={() => onOpenCase(other)}>
      {t(aboutAccount ? 'sharer.showSpotCase' : 'sharer.showPersonCase')}
    </Button>
  );
}
