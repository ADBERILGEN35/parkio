import { UnauthorizedError } from '@parkio/api-client';
import type { Profile, User } from '@parkio/types';
import { Button, Icon, SkeletonBlock, Surface } from '@parkio/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppRuntime } from '@/app/AppRuntimeContext';
import { performLogout } from '@/auth/logout';
import {
  claimPendingProfileFor,
  clearPendingProfile,
  hasPendingProfile,
  isDefaultDisplayName,
} from '@/auth/pendingProfile';
import { useAuthStore } from '@/auth/store';

/** Poll /auth/me once per second… */
const RETRY_INTERVAL_MS = 1_000;
/** …for up to this long before offering a manual retry / sign out. */
const READINESS_WINDOW_MS = 12_000;

/** Where the page is in the provisioning → profile-save handoff. */
type Phase = 'provisioning' | 'saving-profile';

/**
 * Post-register holding screen. After registration the backend returns tokens and
 * `status=ACTIVE`, but the user-service profile/status is provisioned asynchronously
 * (via a Kafka `UserRegistered` event), so protected calls can briefly fail with
 * 403 ACCOUNT_NOT_ACTIVE. This page polls `/auth/me` during a short grace window
 * (the store's `provisioning` flag suppresses the global suspended screen for that
 * window only). Once the profile is ready it persists any registration-captured
 * profile fields (display name / phone) via `PATCH /users/me` and completes the
 * provisioning lifecycle. The fields are only applied when the `/auth/me`
 * identity, the still-current session generation and the pending profile's
 * registered owner all name the same account; the pending profile is claimed
 * (cleared) before the request so a duplicate run cannot re-apply it.
 * RoutePolicyBoundary exclusively owns the resulting navigation.
 * A failed profile save is non-fatal — the account still works and a soft warning
 * is shown.
 */
export function AccountPreparingPage() {
  const {
    authSession,
    authStore,
    sdk: { authApi, usersApi },
  } = useAppRuntime();
  const { t } = useTranslation(['auth', 'common']);
  const setUser = useAuthStore((s) => s.setUser);
  const endProvisioning = useAuthStore((s) => s.endProvisioning);
  const [timedOut, setTimedOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [phase, setPhase] = useState<Phase>('provisioning');
  const [profileWarning, setProfileWarning] = useState(false);
  const [phoneReentryNotice, setPhoneReentryNotice] = useState(false);

  const activeRef = useRef(true);
  /** Identifies the latest readiness run; results of superseded runs are ignored. */
  const runIdRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const isCurrentRun = (runId: number) => activeRef.current && runIdRef.current === runId;

  const finishWithProfile = useCallback(
    async (runId: number, user: User, sessionEpoch: number, deadline: number) => {
      const sessionUnchanged = () => {
        const state = authStore.getState();
        return state.sessionEpoch === sessionEpoch && state.user?.id === user.id;
      };
      // Synchronous ownership check + claim immediately before the mutation:
      // another account's (or an ownerless) pending profile is discarded here.
      const pending = claimPendingProfileFor(user.id);
      if (!hasPendingProfile(pending)) {
        endProvisioning();
        return;
      }

      // The exact credential of the verified session; the SDK stamps this token
      // (not whatever replaced it in storage) and only retries after a refresh
      // that still yields this account.
      const boundAccessToken = authStore.getState().accessToken;
      if (!boundAccessToken) {
        endProvisioning();
        return;
      }

      setPhase('saving-profile');
      // The record may be older than changes made since on another device: only fields the user
      // has not set yet are filled in. The record is already gone, so a failed save is not tried again.
      // The profile is created from the registration event and can still be missing right after
      // sign-in: read it again once per second until the readiness window ends.
      let profile: Profile | undefined;
      while (profile === undefined) {
        try {
          profile = await usersApi.getMyProfile();
        } catch {
          if (!isCurrentRun(runId) || !sessionUnchanged()) return;
          if (Date.now() >= deadline) {
            setProfileWarning(true);
            return;
          }
          await new Promise<void>((resolve) => {
            timerRef.current = setTimeout(resolve, RETRY_INTERVAL_MS);
          });
        }
        if (!isCurrentRun(runId) || !sessionUnchanged()) return;
      }
      if (profile.authUserId !== user.id) {
        endProvisioning();
        return;
      }
      const displayName =
        pending.displayName && isDefaultDisplayName(profile.displayName, profile.email ?? user.email, user.id)
          ? pending.displayName
          : undefined;
      const phoneNumber = pending.phoneNumber && !profile.phoneNumber ? pending.phoneNumber : undefined;
      const requestPhoneReentry = Boolean(
        pending.needsPhoneReentry && !pending.phoneNumber && !profile.phoneNumber,
      );

      if (!displayName && !phoneNumber) {
        if (requestPhoneReentry) {
          setPhoneReentryNotice(true);
        } else {
          endProvisioning();
        }
        return;
      }

      try {
        await usersApi.updateMyProfileAs(
          {
            accessToken: boundAccessToken,
            allowRetry: (refreshedAccessToken) => {
              const state = authStore.getState();
              return state.accessToken === refreshedAccessToken && state.user?.id === user.id;
            },
          },
          { displayName, phoneNumber },
        );
        if (!isCurrentRun(runId) || !sessionUnchanged()) return;
        if (requestPhoneReentry) {
          setPhoneReentryNotice(true);
          return;
        }
        endProvisioning();
      } catch {
        if (!isCurrentRun(runId) || !sessionUnchanged()) return;
        setProfileWarning(true);
      }
    },
    [authStore, endProvisioning, usersApi],
  );

  const runReadiness = useCallback(() => {
    activeRef.current = true;
    const runId = ++runIdRef.current;
    setTimedOut(false);
    const deadline = Date.now() + READINESS_WINDOW_MS;

    const attempt = async () => {
      if (!isCurrentRun(runId)) return;
      // The session generation this identity lookup is issued under.
      const sessionEpoch = authStore.getState().sessionEpoch;
      try {
        const user = await authApi.me();
        if (!isCurrentRun(runId)) return;
        const state = authStore.getState();
        if (state.sessionEpoch !== sessionEpoch) {
          // The session changed while /auth/me was in flight: that answer belongs
          // to an earlier auth generation and authorizes nothing. Re-check.
          timerRef.current = setTimeout(() => void attempt(), 0);
          return;
        }
        if (state.user?.id !== user.id) {
          // Identity disagreement within one generation: fail closed.
          clearPendingProfile();
          endProvisioning();
          return;
        }
        setUser(user);
        await finishWithProfile(runId, user, authStore.getState().sessionEpoch, deadline);
      } catch (error) {
        if (!isCurrentRun(runId)) return;
        // A session that ended leaves this page through the route policy. One that is kept while
        // its calls fail as expired goes on to the retry and sign-out actions.
        if (error instanceof UnauthorizedError && !authStore.getState().accessToken) return;
        if (Date.now() >= deadline) {
          setTimedOut(true);
          return;
        }
        timerRef.current = setTimeout(() => void attempt(), RETRY_INTERVAL_MS);
      }
    };

    void attempt();
  }, [authApi, authStore, endProvisioning, finishWithProfile, setUser]);

  useEffect(() => {
    runReadiness();
    return () => {
      activeRef.current = false;
      clearTimer();
    };
  }, [runReadiness]);

  const onRetry = () => {
    clearTimer();
    setProfileWarning(false);
    setPhoneReentryNotice(false);
    setPhase('provisioning');
    runReadiness();
  };

  const onContinue = () => {
    endProvisioning();
  };

  const onSignOut = async () => {
    setSigningOut(true);
    activeRef.current = false;
    clearTimer();
    try {
      await performLogout(authSession);
    } finally {
      setSigningOut(false);
    }
  };

  if (profileWarning || phoneReentryNotice) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-lg bg-background px-md py-xl text-on-background">
        <Surface level="card" className="w-full max-w-md p-lg text-center">
          <span className="mx-auto mb-md flex h-16 w-16 items-center justify-center rounded-full bg-tertiary-container/40 text-tertiary">
            <Icon name="info" className="text-[32px] leading-none" />
          </span>
          <h1 className="m-0 text-headline-md text-on-surface">{t('auth:preparing.readyTitle')}</h1>
          <p className="m-0 mt-sm text-body-md text-on-surface-variant">
            {phoneReentryNotice && !profileWarning
              ? t('auth:preparing.phoneReentry')
              : t('auth:preparing.profileWarning')}
          </p>
          <div className="mt-lg flex justify-center">
            <Button onClick={onContinue}>
              {t('auth:preparing.continue')}
              <Icon name="arrow_forward" className="text-[16px] leading-none" />
            </Button>
          </div>
        </Surface>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-lg bg-background px-md py-xl text-on-background">
      <Surface level="card" className="w-full max-w-md p-lg text-center">
        <span className="mx-auto mb-md flex h-16 w-16 items-center justify-center rounded-full bg-primary-container/50 text-primary">
          {timedOut ? (
            <Icon name="schedule" className="text-[32px] leading-none" />
          ) : (
            <SkeletonBlock className="h-8 w-8" rounded="full" />
          )}
        </span>
        <h1 className="m-0 text-headline-md text-on-surface">{t('auth:preparing.title')}</h1>
        {timedOut ? (
          <p className="m-0 mt-sm text-body-md text-on-surface-variant">{t('auth:preparing.timeout')}</p>
        ) : (
          <p className="m-0 mt-sm text-body-md text-on-surface-variant" role="status">
            {phase === 'saving-profile'
              ? t('auth:preparing.savingProfile')
              : t('auth:preparing.waiting')}
          </p>
        )}
        {timedOut ? (
          <div className="mt-lg flex flex-col items-center justify-center gap-sm sm:flex-row">
            <Button onClick={onRetry} disabled={signingOut}>
              <Icon name="refresh" className="text-[16px] leading-none" />
              {t('auth:preparing.tryAgain')}
            </Button>
            <Button variant="ghost" onClick={onSignOut} disabled={signingOut}>
              <Icon name="logout" className="text-[16px] leading-none" />
              {signingOut ? t('auth:preparing.signingOut') : t('auth:preparing.signOut')}
            </Button>
          </div>
        ) : null}
      </Surface>
    </main>
  );
}
