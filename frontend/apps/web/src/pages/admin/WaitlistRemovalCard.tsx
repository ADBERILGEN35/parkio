import { isParkioApiError } from '@parkio/api-client';
import type { WaitlistAdminEntry } from '@parkio/types';
import { Button, Card, Input, SoftBadge } from '@parkio/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { useAccountMutation } from '@/data/hooks/useAccountMutation';
import { adminKeys } from '@/data/keys';
import { formatInstant } from '@/lib/format';
import { useLateFailure } from '@/lib/useLateFailure';
import { createForgotPasswordSchema } from '@/lib/validation/localized-schemas';
import { AdminConfirmDialog } from './AdminConfirmDialog';

/** The entry left the list before this removal: by its owner's link, or by another administrator. */
function hadLeft(error: unknown): boolean {
  return isParkioApiError(error) && (error.status === 409 || error.status === 404);
}

/**
 * Finds an entry of the waiting list by its address and takes it off, for a person who asks by mail or lost
 * the link in their message. The address is sent in the body of a request and kept nowhere else: not in this
 * page's own address, which holds the filters of the table, and not in a key of the query cache.
 */
export function WaitlistRemovalCard() {
  const { waitlistApi } = useParkioSdk();
  const { t } = useTranslation(['admin', 'validation']);
  const queryClient = useQueryClient();
  const [address, setAddress] = useState('');
  const [addressError, setAddressError] = useState<string>();
  const [confirming, setConfirming] = useState<WaitlistAdminEntry | null>(null);
  const [outcome, setOutcome] = useState<{ refusal?: unknown } | null>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);

  // The dialog gives the focus back to the button that opened it, which has gone with the entry.
  useEffect(() => {
    if (outcome) outcomeRef.current?.focus();
  }, [outcome]);

  const search = useMutation({ mutationFn: (email: string) => waitlistApi.adminFindByAddress(email) });

  const finish = (refusal?: unknown) => {
    setConfirming(null);
    search.reset();
    setAddress('');
    setOutcome({ refusal });
    void queryClient.invalidateQueries({ queryKey: adminKeys.waitlistRoot() });
  };
  const tellLate = useLateFailure();
  const removal = useAccountMutation(adminKeys.waitlistRoot(), {
    mutationFn: (entry: WaitlistAdminEntry) => waitlistApi.adminWithdraw(entry.id),
    onSuccess: () => finish(),
    onError: (error, entry) => {
      tellLate(error, {
        about: entry.email,
        failed: hadLeft(error) ? '' : t('waitlist.removal.notRemoved'),
        check: [adminKeys.waitlistRoot()],
      });
      if (hadLeft(error)) finish(error);
    },
  });

  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    if (search.isPending) return;
    setOutcome(null);
    const checked = createForgotPasswordSchema(t).safeParse({ email: address });
    setAddressError(checked.error?.issues[0]?.message);
    search.reset();
    if (checked.success) search.mutate(checked.data.email);
  };

  const found = search.data;

  return (
    <Card title={t('waitlist.removal.title')} className="mb-lg">
      <p className="mb-md mt-0 text-body-md text-on-surface-variant">{t('waitlist.removal.description')}</p>
      <form noValidate onSubmit={onSearch} className="flex max-w-md flex-col gap-sm">
        <Input
          label={t('waitlist.removal.addressLabel')}
          type="email"
          autoComplete="off"
          value={address}
          error={addressError}
          onChange={(event) => setAddress(event.target.value)}
        />
        {/* Not disabled while it searches: a disabled button loses the keyboard's place on the page. */}
        <Button type="submit" variant="secondary" className="self-start">
          {search.isPending ? t('waitlist.removal.searching') : t('waitlist.removal.search')}
        </Button>
      </form>

      <div aria-live="polite">
        {found === null ? (
          <p className="mb-0 mt-md break-words text-body-md text-on-surface">
            {t('waitlist.removal.notFound', { email: search.variables })}
          </p>
        ) : null}
        {found ? (
          <dl className="mb-0 mt-md grid grid-cols-1 gap-sm sm:grid-cols-2">
            <div>
              <dt className="text-label-md text-on-surface-variant">{t('waitlist.table.email')}</dt>
              <dd className="m-0 mt-xs break-words">{found.email}</dd>
            </div>
            <div>
              <dt className="text-label-md text-on-surface-variant">{t('waitlist.table.fullName')}</dt>
              <dd className="m-0 mt-xs break-words">
                {found.fullName?.trim() ? found.fullName : t('waitlist.table.nameNotProvided')}
              </dd>
            </div>
            <div>
              <dt className="text-label-md text-on-surface-variant">{t('waitlist.table.status')}</dt>
              <dd className="m-0 mt-xs">
                <SoftBadge>{t(`waitlist.status.${found.status}`)}</SoftBadge>
              </dd>
            </div>
            <div>
              <dt className="text-label-md text-on-surface-variant">{t('waitlist.table.created')}</dt>
              <dd className="m-0 mt-xs">{formatInstant(found.createdAt)}</dd>
            </div>
          </dl>
        ) : null}
      </div>
      {found ? (
        <Button
          type="button"
          variant="destructive-soft"
          className="mt-md"
          onClick={() => {
            removal.reset();
            setConfirming(found);
          }}
        >
          {t('waitlist.removal.remove')}
        </Button>
      ) : null}
      {search.isError ? (
        <div className="mt-md">
          <FriendlyApiErrorMessage error={search.error} />
        </div>
      ) : null}

      {outcome ? (
        <div
          ref={outcomeRef}
          tabIndex={-1}
          className="mt-md rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {outcome.refusal ? (
            <FriendlyApiErrorMessage error={outcome.refusal} />
          ) : (
            <p role="status" className="m-0 text-body-md font-semibold text-on-surface">
              {t('waitlist.removal.done')}
            </p>
          )}
        </div>
      ) : null}

      <AdminConfirmDialog
        open={confirming !== null}
        title={t('waitlist.removal.confirmTitle')}
        description={t('waitlist.removal.confirmDescription', { email: confirming?.email })}
        confirmLabel={t('waitlist.removal.remove')}
        reasonRequired={false}
        busy={removal.isPending}
        error={removal.isError ? <FriendlyApiErrorMessage error={removal.error} /> : null}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          if (confirming) removal.mutate(confirming);
        }}
      />
    </Card>
  );
}
