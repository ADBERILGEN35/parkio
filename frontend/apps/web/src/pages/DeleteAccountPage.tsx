import { isParkioApiError } from '@parkio/api-client';
import { accountDeletionTexts, type AccountDeletionTextKey } from '@parkio/types';
import { Button, Icon, Surface } from '@parkio/ui';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { describeAuthError } from '@/api/error-messages';
import { useAppRuntime } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { ErrorMessage } from '@/components/ErrorMessage';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';
import { RouteFallback } from '@/components/RouteFallback';
import { PasswordInput } from '@/components/auth/PasswordInput';
import { useAccountDeletionStatusQuery } from '@/data/hooks/useAccountDeletionStatusQuery';
import { useSignedInAccount } from '@/data/hooks/useAccountMutation';
import { tellSignedOutEverywhere } from '@/lib/shareDraft';
import { showError } from '@/lib/toast';
import { AuthSplitLayout } from '@/pages/auth/AuthSplitLayout';
import { ROUTE_IDS, getRoutePath } from '@/routing/route-manifest';

type Texts = Record<AccountDeletionTextKey, string>;

function useDeletionTexts(): Texts {
  const { i18n } = useTranslation();
  return accountDeletionTexts(i18n.language === 'en' ? 'en' : 'tr');
}

/** What is known of a deletion request once its account is signed out. Kept in the page's history entry. */
interface DeletionOutcome {
  readonly deletion: 'started' | 'unknown';
}

/**
 * Deletion of the signed-in account (`/delete-account`). An app store may link to the address: signed
 * out, it leads through sign-in and back. While the server does not offer deletion it leads to the
 * profile, which has no entry for it either.
 */
export function DeleteAccountPage() {
  const { t } = useTranslation('errors');
  const texts = useDeletionTexts();
  const user = useAuthStore((state) => state.user);
  const status = useAccountDeletionStatusQuery();

  // Until the server has said that it offers deletion, the page does not speak of it.
  if (status.isPending) return <RouteFallback />;
  if (status.data === null) return <Navigate to={getRoutePath(ROUTE_IDS.PROFILE)} replace />;

  let content: ReactNode;
  if (status.data?.status === 'NONE') {
    content = <DeletionForm texts={texts} email={user?.email ?? ''} />;
  } else if (status.data) {
    content = <p className="m-0 text-body-md text-on-surface">{t('errors:code.ACCOUNT_ERASURE_IN_PROGRESS')}</p>;
  } else {
    content = <RetryableErrorAlert error={status.error} onRetry={status.refetch} retrying={status.isFetching} />;
  }

  return (
    <div className="mx-auto w-full max-w-3xl min-w-0 px-md py-lg text-on-background md:px-xl">
      <header className="mb-lg min-w-0">
        <h1 className="m-0 break-words text-headline-lg-mobile text-on-surface md:text-headline-lg">{texts.title}</h1>
        <p className="m-0 mt-xs break-all text-body-md text-on-surface-variant">{user?.email}</p>
      </header>
      <Surface className="p-lg">{content}</Surface>
    </div>
  );
}

function DeletionForm({ texts, email }: { texts: Texts; email: string }) {
  const {
    authSession,
    sdk: { accountApi },
  } = useAppRuntime();
  const { t } = useTranslation(['validation', 'errors', 'auth']);
  const navigate = useNavigate();
  // The answer can come after a sign-out here and another account's sign-in. It is then not that
  // account's: it signs nobody out, moves no page and says nothing.
  const { accountId, isStillSignedIn, isAnotherSignedIn } = useSignedInAccount();
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string>();
  const [failure, setFailure] = useState<{ message: string; traceId?: string }>();
  const [sending, setSending] = useState(false);
  // Read by a second press before the button has been drawn again.
  const inFlight = useRef(false);
  const onPage = useRef(true);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);

  const refusePassword = (message: string) => {
    setPassword('');
    setPasswordError(message);
    passwordRef.current?.focus();
  };

  /** The account is signed out, by the server or here: what is known is said on a page of its own. */
  const leave = (deletion: DeletionOutcome['deletion']) => {
    // As after "Sign out of all devices": what was typed in the share form goes too, in every tab.
    if (accountId) tellSignedOutEverywhere(accountId);
    authSession.destroyLocalSession();
    navigate(getRoutePath(ROUTE_IDS.DELETION_REQUESTED), {
      replace: true,
      state: { deletion } satisfies DeletionOutcome,
    });
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    setFailure(undefined);
    setPasswordError(undefined);
    if (!password) {
      refusePassword(t('validation:password.required'));
      return;
    }
    inFlight.current = true;
    setSending(true);
    try {
      await accountApi.requestDeletion({ password });
      if (!isAnotherSignedIn()) leave('started');
    } catch (error) {
      if (isAnotherSignedIn()) return;
      const refusal = isParkioApiError(error) && error.status < 500 ? error : undefined;
      if (refusal?.code === 'ACCOUNT_ERASURE_IN_PROGRESS') {
        leave('started');
        return;
      }
      // An auth-service older than the first code answers a wrong password with the second.
      const wrongPassword =
        refusal?.code === 'CURRENT_PASSWORD_INCORRECT' || refusal?.code === 'INVALID_CREDENTIALS';
      if (!isStillSignedIn() && !wrongPassword && (!refusal || refusal.status === 401)) {
        // An earlier request may have arrived although its answer did not, and have ended the session.
        leave('unknown');
        return;
      }
      const { message, traceId } = wrongPassword
        ? { message: texts.wrongPassword, traceId: undefined }
        : refusal
          ? describeAuthError(refusal, t('errors:common.generic'), t)
          : { message: texts.unknown, traceId: isParkioApiError(error) ? error.traceId || undefined : undefined };
      if (!onPage.current) showError(message);
      else if (wrongPassword) refusePassword(message);
      else setFailure({ message, traceId });
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-lg">
      <TextBlock title={texts.goneTitle}>
        <ul className="m-0 list-disc space-y-xs pl-lg">
          <li>{texts.goneProfile}</li>
          <li>{texts.goneParking}</li>
          <li>{texts.gonePhotos}</li>
          <li>{texts.gonePoints}</li>
        </ul>
      </TextBlock>
      <TextBlock title={texts.staysTitle}>{texts.staysSpots}</TextBlock>
      <TextBlock title={texts.effectTitle}>{texts.effect}</TextBlock>

      <div className="flex flex-col gap-md border-t border-outline-variant/30 pt-lg">
        {/* Not shown: tells a password manager whose password the next field asks for. */}
        <input type="text" autoComplete="username" value={email} readOnly hidden />
        <PasswordInput
          ref={passwordRef}
          label={texts.passwordLabel}
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          readOnly={sending}
          error={passwordError}
        />
        {failure ? <ErrorMessage {...failure} /> : null}
        {/* aria-disabled, not disabled: a focused button that becomes disabled drops the keyboard to the page. */}
        <div className="flex flex-wrap gap-sm">
          <Button type="submit" variant="destructive" className="aria-disabled:opacity-60" aria-disabled={sending}>
            <Icon name="delete" className="text-[18px] leading-none" />
            {texts.submit}
          </Button>
          <Button
            variant="secondary"
            className="aria-disabled:opacity-60"
            aria-disabled={sending}
            onClick={() => {
              if (!sending) navigate(getRoutePath(ROUTE_IDS.PROFILE));
            }}
          >
            {texts.cancel}
          </Button>
        </div>
        <p role="status" className="m-0 text-label-sm text-on-surface-variant empty:sr-only">
          {sending ? t('auth:checkEmail.sending') : ''}
        </p>
      </div>
    </form>
  );
}

function TextBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="m-0 text-title-lg text-on-surface">{title}</h2>
      <div className="mt-xs text-body-md text-on-surface-variant">{children}</div>
    </section>
  );
}

/**
 * What is known after a deletion request whose account is signed out (`/deletion-requested`). It is in
 * this file so that it is there without another request. The address alone says nothing, nor does it to
 * an account that has signed in since.
 */
export function DeletionRequestedPage() {
  const { t } = useTranslation('auth');
  const texts = useDeletionTexts();
  const signedIn = useAuthStore((state) => state.isAuthenticated);
  const deletion = (useLocation().state as Partial<DeletionOutcome> | null)?.deletion;

  if (signedIn || (deletion !== 'started' && deletion !== 'unknown')) return <Navigate to="/" replace />;

  const started = deletion === 'started';
  return (
    <AuthSplitLayout
      title={started ? texts.startedTitle : texts.sessionEndedTitle}
      subtitle={started ? texts.startedBody : texts.sessionEndedBody}
    >
      <Link
        to={getRoutePath(started ? ROUTE_IDS.PUBLIC_EXPLORE : ROUTE_IDS.LOGIN)}
        className="font-semibold text-primary hover:underline"
      >
        {started ? t('auth:login.exploreWithoutAccount') : t('auth:checkEmail.signInLink')}
      </Link>
    </AuthSplitLayout>
  );
}
