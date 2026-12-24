import type * as NotificationsTypes from 'expo-notifications';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import NetInfo from '@react-native-community/netinfo';
import { hasAdminRole, hasPrivilegedRole } from '@parkio/types';
import { Platform } from 'react-native';
import { appealRouteFor } from '@/features/moderation/appealRoute';
import { lostPointsRoute, ownedDeeplinkRoute } from '@/features/notifications/ownedDeeplinkRoute';
import type { ParkioLocale } from '@/i18n/translations';
import { isSmartReturnOutcome, SMART_RETURN_OUTCOME_ROUTE } from '@/features/smart-return/returnOutcome';
import { notificationsApi } from '@/services/api';
import { readJson, removeJson, writeJson } from '@/services/jsonStore';
import { useAuthStore } from '@/state/authStore';

/**
 * Push notifications — the single seam over `expo-notifications`.
 *
 * Registers the Expo push token against `POST /notifications/device-token`,
 * handles token refresh, foreground display and tap → in-app route handling.
 *
 * Honest platform limits: on Android, remote push does not work inside Expo Go
 * (SDK 53+); it needs a development/EAS build with FCM. Registration fails
 * soft there. Local notifications and tap routing work everywhere.
 */

/**
 * `expo-notifications` THROWS at import time inside Expo Go on Android (its
 * remote-push module was removed in SDK 53) and this file is in the root
 * layout's import chain — an eager import would keep the app from booting.
 * A try/catch is not enough: Metro reports module-factory throws to LogBox as
 * an uncaught error even when the require site catches them, so in Expo Go on
 * Android the require must never run at all.
 */
const pushRuntimeAvailable = !(
  Platform.OS === 'android' &&
  Constants.executionEnvironment === ExecutionEnvironment.StoreClient
);

const Notifications: typeof NotificationsTypes | null = (() => {
  if (!pushRuntimeAvailable) {
    if (__DEV__) {
      console.info('[push] expo-notifications skipped: Expo Go on Android has no remote push.');
    }
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-notifications') as typeof NotificationsTypes;
  } catch (error) {
    if (__DEV__) {
      console.info('[push] expo-notifications unavailable in this runtime:', error);
    }
    return null;
  }
})();

/**
 * Asks for the OS notification permission. Only for a press after a sentence of the app's own
 * (onboarding, preferences): Android shows its question twice at most. Fails soft.
 */
export async function requestPushPermissions(): Promise<void> {
  if (!Notifications) return;
  try {
    await Notifications.requestPermissionsAsync();
  } catch {
    // Push unavailable in this runtime — the sentence is already shown, fail soft.
  }
}

/** `askable`: refused or never asked for, and the phone still shows its question. */
export type PushPermission = 'granted' | 'askable' | 'blocked';

/** What the phone allows now; null where this runtime has no push or does not say. */
export async function readPushPermission(): Promise<PushPermission | null> {
  if (!Notifications) return null;
  try {
    const { granted, canAskAgain } = await Notifications.getPermissionsAsync();
    if (granted) return 'granted';
    return canAskAgain ? 'askable' : 'blocked';
  } catch {
    return null;
  }
}

export interface PushRegistration {
  token: string;
  platform: 'ios' | 'android';
  /** Backend id of the registered token — used to deactivate on logout. */
  backendTokenId: string | null;
}

let registration: PushRegistration | null = null;
let tokenRefreshSubscription: NotificationsTypes.EventSubscription | null = null;
let stopSessionWatch: (() => void) | null = null;
/** The attempt running for one session; another session starts its own. */
let attemptInFlight: { sessionEpoch: number; promise: Promise<PushRegistration | null> } | null =
  null;

/** Sign-out waits at most this long for the push clean-up, network calls included. */
export const PUSH_UNREGISTER_LIMIT_MS = 5_000;

/**
 * A token the server may hold without an id this process keeps: the POST failed, its answer was
 * lost after the server stored it, or the registration was dropped to be made again because Expo
 * could not be told about a replaced device token. Sign-out registers it again to learn the id and
 * deactivate it.
 */
let unconfirmed: { token: string; sessionEpoch: number } | null = null;

/** Failed attempts of one session, so retries back off instead of running on every foreground. */
let failures: { sessionEpoch: number; count: number; lastAt: number } | null = null;

/**
 * A release of this device's push token still to be done (MAUTH-12), kept across restarts. See
 * {@link releasePushTokenOnDevice}.
 */
const DEVICE_RELEASE_KEY = 'push-device-release';
/** The device release running now. A registration waits for it before it asks for a token. */
let releaseInFlight: Promise<void> | null = null;
/** Stops watching for the moments to try a pending device release again. */
let stopReleaseWatch: (() => void) | null = null;
/** Bumped when a pending device release ends, so that an older attempt or read changes nothing. */
let releaseGeneration = 0;

export const PUSH_RETRY_BASE_MS = 30_000;
const PUSH_RETRY_MAX_MS = 15 * 60_000;

function retryDelayMs(count: number): number {
  return Math.min(PUSH_RETRY_BASE_MS * 2 ** Math.max(0, count - 1), PUSH_RETRY_MAX_MS);
}

function recordFailure(sessionEpoch: number): void {
  const count = failures?.sessionEpoch === sessionEpoch ? failures.count + 1 : 1;
  failures = { sessionEpoch, count, lastAt: Date.now() };
}

function failedIn(sessionEpoch: number): boolean {
  return failures?.sessionEpoch === sessionEpoch;
}

function backingOff(sessionEpoch: number): boolean {
  if (!failures || failures.sessionEpoch !== sessionEpoch) return false;
  return Date.now() - failures.lastAt < retryDelayMs(failures.count);
}

/**
 * Drops this process's registration without a server call. A registration belongs to the session
 * that made it: after that session ends, the next sign-in registers the token again, and the
 * server hands it over from the previous account (#546).
 */
function forgetRegistration(): void {
  registration = null;
  unconfirmed = null;
  tokenRefreshSubscription?.remove();
  tokenRefreshSubscription = null;
  stopSessionWatch?.();
  stopSessionWatch = null;
}

/**
 * Removes this app's delivered notifications from the tray and the lock screen, so the next
 * person using the phone cannot read the previous user's notices. Fails soft.
 */
export async function dismissDeliveredNotifications(): Promise<void> {
  if (!Notifications) return;
  try {
    await Notifications.dismissAllNotificationsAsync();
  } catch {
    // Not available in this runtime: nothing was delivered here.
  }
}

/**
 * Android channel of every push that asks for no action now (D-P23, C29): importance LOW, so no
 * sound and no pop-up, still in the notification list. Urgent pushes (Smart Return, parking-session
 * reminders) stay on `default`. The server names the channel of each push.
 */
export const QUIET_CHANNEL_ID = 'quiet';
const QUIET_CHANNEL_NAMES: Record<ParkioLocale, string> = { tr: 'Parkio (sessiz)', en: 'Parkio (silent)' };
/** Where LocaleProvider keeps the app's language choice; Turkish when there is none. */
const LOCALE_STORE_KEY = 'locale';

/**
 * Show notifications while foregrounded (banner, no sound). The tray is cleared when a session
 * ends by watchAccountLeaves() in features/auth/perUserState.
 */
export function configureForegroundHandling(): void {
  if (!Notifications) return;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
  if (Platform.OS === 'android') {
    void Notifications.setNotificationChannelAsync('default', {
      name: 'Parkio',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
    // Named in the app's language at start; a language changed later shows at the next start.
    const notifications = Notifications;
    void readJson<ParkioLocale>(LOCALE_STORE_KEY)
      .then((locale) =>
        notifications.setNotificationChannelAsync(QUIET_CHANNEL_ID, {
          name: QUIET_CHANNEL_NAMES[locale === 'en' ? 'en' : 'tr'],
          importance: notifications.AndroidImportance.LOW,
        }),
      )
      .catch((error: unknown) => {
        // A push sent on `quiet` then shows on expo-notifications' fallback channel.
        console.warn('[push] quiet channel setup failed', error instanceof Error ? error.message : 'error');
      });
  }
}

async function registerTokenWithBackend(token: string): Promise<string | null> {
  try {
    const result = await notificationsApi.registerDeviceToken(
      token,
      Platform.OS === 'ios' ? 'IOS' : 'ANDROID',
    );
    return result.id;
  } catch (error) {
    console.warn('[push] token registration failed', error);
    return null;
  }
}

/**
 * Register for remote push, where the permission is already granted. It never asks for one: that
 * takes a press ({@link requestPushPermissions}).
 *
 * A failed attempt (no Expo token, or no id from the server) is not remembered as done: a later
 * call tries again, after a back-off. `retry` marks such a later call (the app returning to the
 * foreground): it does nothing while backing off.
 */
export function registerForPushNotifications(options?: {
  retry?: boolean;
}): Promise<PushRegistration | null> {
  if (!Notifications) return Promise.resolve(null);
  if (registration) return Promise.resolve(registration);
  const sessionEpoch = useAuthStore.getState().sessionEpoch;
  if (attemptInFlight?.sessionEpoch === sessionEpoch) return attemptInFlight.promise;
  const retry = options?.retry ?? false;
  if (retry && backingOff(sessionEpoch)) return Promise.resolve(null);
  const attempt = {
    sessionEpoch,
    promise: attemptRegistration(Notifications).finally(() => {
      if (attemptInFlight === attempt) attemptInFlight = null;
    }),
  };
  attemptInFlight = attempt;
  return attempt.promise;
}

/**
 * An earlier session's registration reached the server after that session ended, so the device
 * token may now be active for that account again. A signed-in session registers the token once
 * more after it, which hands the token over to the current account on the server.
 */
function reclaimToken(token: string): void {
  if (useAuthStore.getState().status !== 'authenticated') return;
  const epoch = useAuthStore.getState().sessionEpoch;
  const current = attemptInFlight?.sessionEpoch === epoch ? attemptInFlight.promise : null;
  void (current ?? Promise.resolve(null)).then(() => {
    if (useAuthStore.getState().sessionEpoch !== epoch) return;
    if (registration?.token !== token) {
      void registerForPushNotifications({ retry: true });
      return;
    }
    void registerTokenWithBackend(token).then((id) => {
      if (id && registration?.token === token && useAuthStore.getState().sessionEpoch === epoch) {
        registration = { ...registration, backendTokenId: id };
      }
    });
  });
}

async function attemptRegistration(
  Notifications: typeof NotificationsTypes,
): Promise<PushRegistration | null> {
  const sessionEpoch = useAuthStore.getState().sessionEpoch;
  const sameSession = () => useAuthStore.getState().sessionEpoch === sessionEpoch;
  try {
    if (!(await Notifications.getPermissionsAsync()).granted) return null;

    // A device release still running (MAUTH-12) must not give up the token asked for here.
    if (releaseInFlight) await withinPushLimit(releaseInFlight);
    // Throws inside Expo Go on Android (no FCM) — fails soft with a log.
    const expoToken = await Notifications.getExpoPushTokenAsync();
    // The session ended during the permission or token step: send nothing. Without a session the
    // POST gets a 401, and its handler would clear the tokens of a sign-in being saved right now.
    if (!sameSession()) return null;
    const backendTokenId = await registerTokenWithBackend(expoToken.data);
    // The session ended meanwhile: keep nothing, so the next sign-in registers again, and take the
    // token back for a session that has started since.
    if (!sameSession()) {
      if (backendTokenId) reclaimToken(expoToken.data);
      return null;
    }
    if (!backendTokenId) {
      unconfirmed = { token: expoToken.data, sessionEpoch };
      recordFailure(sessionEpoch);
      return null;
    }
    unconfirmed = null;
    failures = null;
    stopOwedRelease?.();
    stopOwedRelease = null;
    registration = {
      token: expoToken.data,
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
      backendTokenId,
    };

    // Every session-clearing path (sign-out, an expired or revoked session, a failed refresh or
    // session write) goes through clearSession(), which bumps sessionEpoch.
    stopSessionWatch?.();
    stopSessionWatch = useAuthStore.subscribe((state) => {
      if (state.sessionEpoch !== sessionEpoch) forgetRegistration();
    });

    // Token refresh: the push service replaced this device's token. The listener hands over the
    // platform's own token, but the server sends through Expo and must hold the Expo push token:
    // asking Expo for it with the new device token also points the Expo token at that device token.
    // The backend upserts by token, so only an Expo token that changed is registered again.
    tokenRefreshSubscription?.remove();
    tokenRefreshSubscription = Notifications.addPushTokenListener((devicePushToken) => {
      void Notifications.getExpoPushTokenAsync({ devicePushToken }).then(
        (expoToken) => {
          if (!registration || !sameSession() || expoToken.data === registration.token) return;
          const nextToken = expoToken.data;
          void registerTokenWithBackend(nextToken).then((id) => {
            if (!registration || !sameSession()) return;
            if (id) {
              registration = { ...registration, token: nextToken, backendTokenId: id };
            } else {
              // Not confirmed: register again on a later attempt, and deactivate it at sign-out.
              registration = null;
              unconfirmed = { token: nextToken, sessionEpoch };
              recordFailure(sessionEpoch);
            }
          });
        },
        () => {
          // Expo was not told about the new device token and still sends to the replaced one:
          // register again on a later attempt, which asks Expo anew; until then sign-out learns
          // the registered token's id again to deactivate it.
          if (!registration || !sameSession()) return;
          unconfirmed = { token: registration.token, sessionEpoch };
          registration = null;
          recordFailure(sessionEpoch);
        },
      );
    });
    return registration;
  } catch (error) {
    if (__DEV__) {
      console.info('[push] registration unavailable in this runtime:', error);
    }
    // The Expo token request can fail on the network: try again later.
    if (sameSession()) recordFailure(sessionEpoch);
    return null;
  }
}

/** Whether this process holds a push registration (permission granted, token registered). */
export function hasPushRegistration(): boolean {
  return registration !== null;
}

/**
 * Best-effort deactivation on logout so a signed-out device stops receiving pushes. Finishes
 * within {@link PUSH_UNREGISTER_LIMIT_MS}, so sign-out never waits long on the network, and a
 * request refused meanwhile is part of the sign-out, not a session the server ended. When the server
 * could not be told, this device gives the token up itself once the session has ended (MC-12).
 */
export async function unregisterPushToken(): Promise<void> {
  const release = useAuthStore.getState().beginUserSignOut();
  const sessionEpoch = useAuthStore.getState().sessionEpoch;
  let limitPassed = false;
  // After the limit or once the session has ended, the clean-up sends nothing and changes
  // nothing: by then the state may belong to the next session.
  const stale = () => limitPassed || useAuthStore.getState().sessionEpoch !== sessionEpoch;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const limit = new Promise<void>((settle) => {
    timer = setTimeout(() => {
      limitPassed = true;
      settle();
    }, PUSH_UNREGISTER_LIMIT_MS);
  });
  let told = false;
  try {
    told = await Promise.race([deactivateThisSessionsToken(sessionEpoch, stale), limit.then(() => false)]);
  } finally {
    if (timer) clearTimeout(timer);
    if (!told) releaseOnceSignedOut(sessionEpoch);
    release();
  }
}

/** True when the server holds no active token of this session any more, as far as this run knows. */
async function deactivateThisSessionsToken(
  sessionEpoch: number,
  stale: () => boolean,
): Promise<boolean> {
  // Read before any wait: this session's registration, token and running attempt.
  let backendTokenId = registration?.backendTokenId ?? null;
  const pendingFor = () =>
    unconfirmed && unconfirmed.sessionEpoch === sessionEpoch ? unconfirmed.token : null;
  let pending = pendingFor();
  const running = attemptInFlight?.sessionEpoch === sessionEpoch ? attemptInFlight.promise : null;
  // Nothing got through in this run: the token of an earlier run may still be active there.
  let notReached = failedIn(sessionEpoch);
  forgetRegistration();
  failures = null;
  try {
    if (running) {
      // A registration still running for this session would otherwise land after the sign-out.
      const late = await running.catch(() => null);
      if (stale()) return false;
      notReached ||= failedIn(sessionEpoch);
      backendTokenId = late?.backendTokenId ?? backendTokenId;
      pending = pending ?? pendingFor();
      forgetRegistration();
    }
    // The server may hold a token whose id never reached the app: registering it again (an
    // upsert by token) returns the id to deactivate.
    if (!backendTokenId && pending) {
      const confirmed = await notificationsApi.registerDeviceToken(
        pending,
        Platform.OS === 'ios' ? 'IOS' : 'ANDROID',
      );
      if (stale()) return false;
      backendTokenId = confirmed.id;
    }
    if (!backendTokenId) return !notReached;
    await notificationsApi.deactivateDeviceToken(backendTokenId);
    return true;
  } catch (error) {
    console.warn('[push] token deactivation failed', error);
    return false;
  }
}

/** Stops waiting for the end of a session whose token the server could not be told to drop. */
let stopOwedRelease: (() => void) | null = null;

/** Not before the session ends: a refused password change keeps it, and registers the token again. */
function releaseOnceSignedOut(sessionEpoch: number): void {
  stopOwedRelease?.();
  stopOwedRelease = null;
  const releaseIfOver = () => {
    const state = useAuthStore.getState();
    if (state.sessionEpoch === sessionEpoch) return false;
    stopOwedRelease?.();
    stopOwedRelease = null;
    if (state.status === 'anonymous') void releasePushTokenOnDevice();
    return true;
  };
  if (!releaseIfOver()) stopOwedRelease = useAuthStore.subscribe(releaseIfOver);
}

/**
 * Gives this device's push token up at the push service (MAUTH-12), for a sign-out that cannot
 * deactivate it on the server: the sign-out on the session-restore screen has no session to send
 * the deactivation with, and no registration of this run to name. Without it the device keeps
 * receiving the signed-out account's pushes. Once the push service refuses the token, the
 * server's next send to it comes back as DeviceNotRegistered and the server deactivates it; the
 * next sign-in gets a token again and registers it for that account.
 *
 * iOS gives the token up on the device at once. Android asks Firebase, which needs the network: a
 * release that fails, or whose automatic re-registration could not be turned off, stays pending,
 * also across a restart ({@link resumePushTokenRelease}). It is tried again when the connection
 * comes back while nobody is signed in, until it works or a session begins (whose registration
 * takes the token over). While the automatic registration is still on, a start may register the
 * device again before the retry runs. The caller waits at most {@link PUSH_UNREGISTER_LIMIT_MS};
 * fails soft.
 */
export async function releasePushTokenOnDevice(): Promise<void> {
  if (!Notifications) return;
  // Stored before the attempt, so that a restart in between still finishes it.
  const stored = writeJson(DEVICE_RELEASE_KEY, true);
  watchPendingRelease();
  const attempt = attemptDeviceRelease();
  await stored;
  await withinPushLimit(attempt);
}

/**
 * Takes up a device release that an earlier run could not finish (MAUTH-12): tried once nobody is
 * signed in, given up when the start restores a session. Call once at start.
 */
export async function resumePushTokenRelease(): Promise<void> {
  if (!Notifications) return;
  const generation = releaseGeneration;
  const pending = (await readJson<unknown>(DEVICE_RELEASE_KEY)) === true;
  // A release that ended or started in this run meanwhile is the one that counts.
  if (!pending || generation !== releaseGeneration || stopReleaseWatch) return;
  const { status } = useAuthStore.getState();
  if (status === 'authenticated') {
    endPendingRelease();
    return;
  }
  watchPendingRelease();
  if (status === 'anonymous') void attemptDeviceRelease();
}

/**
 * While a device release is pending: tries it again when the app is signed out and when the
 * connection comes back while nobody is signed in, and gives it up once a session begins, since
 * that session's registration takes the token over (a release after it would end its pushes).
 */
function watchPendingRelease(): void {
  if (stopReleaseWatch) return;
  let wasConnected: boolean | null = null;
  const stopNetInfo = NetInfo.addEventListener((state) => {
    if (state.isConnected === null) return;
    // NetInfo reports the current state at once on subscribing: only a change to online counts.
    const reconnected = state.isConnected && wasConnected === false;
    wasConnected = state.isConnected;
    if (reconnected && useAuthStore.getState().status === 'anonymous') {
      void attemptDeviceRelease();
    }
  });
  const stopAuthWatch = useAuthStore.subscribe((state, previous) => {
    if (state.status === previous.status) return;
    if (state.status === 'authenticated') endPendingRelease();
    else if (state.status === 'anonymous') void attemptDeviceRelease();
  });
  stopReleaseWatch = () => {
    stopNetInfo();
    stopAuthWatch();
  };
}

function attemptDeviceRelease(): Promise<void> {
  if (!Notifications) return Promise.resolve();
  if (releaseInFlight) return releaseInFlight;
  const notifications = Notifications;
  const generation = releaseGeneration;
  const attempt: Promise<void> = (async () => {
    try {
      // First: while expo-notifications' automatic server registration is on (getExpoPushTokenAsync
      // turns it on), it registers the device again at the next start and points the Expo token at
      // it, which would undo the release. The next sign-in's registration turns it on again.
      // expo-notifications 56 rejects this on iOS (fixed upstream by expo/expo#54431, patched in
      // frontend/patches): should it fail, the token is still given up, and the release stays
      // pending so that turning it off is tried again.
      const autoRegistrationOff = await notifications.setAutoServerRegistrationEnabledAsync(false).then(
        () => true,
        (error: unknown) => {
          console.warn(
            '[push] automatic push registration could not be turned off',
            error instanceof Error ? error.message : 'error',
          );
          return false;
        },
      );
      await notifications.unregisterForNotificationsAsync();
      if (autoRegistrationOff && generation === releaseGeneration) endPendingRelease();
    } catch (error) {
      // Android without a connection: tried again when it comes back (watchPendingRelease).
      console.warn(
        '[push] device token release failed',
        error instanceof Error ? error.message : 'error',
      );
    }
  })().finally(() => {
    if (releaseInFlight === attempt) releaseInFlight = null;
  });
  releaseInFlight = attempt;
  return attempt;
}

/** No device release is pending any more: it was done, or a session took the token over. */
function endPendingRelease(): void {
  releaseGeneration += 1;
  stopReleaseWatch?.();
  stopReleaseWatch = null;
  void removeJson(DEVICE_RELEASE_KEY);
}

/** Settles when `work` does, or after {@link PUSH_UNREGISTER_LIMIT_MS}, whichever is first. */
async function withinPushLimit(work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const limit = new Promise<void>((settle) => {
    timer = setTimeout(settle, PUSH_UNREGISTER_LIMIT_MS);
  });
  try {
    await Promise.race([work, limit]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Backend `data.route` payloads were minted against the v1 app's file layout.
 * Map them onto v2 routes so existing notification templates keep deep-linking.
 * Unknown/malformed routes land on the notifications screen.
 */
const ROUTE_MAP: Record<string, string> = {
  '/(main)/(tabs)/map': '/(main)/(tabs)/map',
  '/(main)/map': '/(main)/(tabs)/map',
  '/map': '/(main)/(tabs)/map',
  '/map?parkingSession=active': '/(main)/(tabs)/map',
  '/(main)/(tabs)/notifications': '/(main)/notifications',
  '/(main)/(tabs)/profile': '/(main)/(tabs)/profile',
  '/(main)/upload': '/(main)/share',
  '/(main)/smart-return': '/(main)/smart-return',
  '/(main)/my-spots': '/(main)/(tabs)/my-spots',
  '/(main)/leaderboard': '/(main)/(tabs)/leaderboard',
  '/(main)/impact': '/(main)/impact',
  '/(main)/reports': '/(main)/reports',
  '/(main)/moderation': '/(main)/moderation',
  '/(main)/analytics': '/(main)/moderation/analytics',
  '/(main)/profile-edit': '/(main)/profile/edit',
};

const MODERATOR_ROUTES = new Set(['/(main)/moderation']);
const ADMIN_ONLY_ROUTES = new Set(['/(main)/moderation/analytics']);

const FALLBACK_ROUTE = '/(main)/notifications';

/** Staff routes require the same roles the gateway enforces. */
export function guardNotificationRoute(route: string, roles: string[]): string {
  if (MODERATOR_ROUTES.has(route) && !hasPrivilegedRole(roles)) {
    return FALLBACK_ROUTE;
  }
  if (ADMIN_ONLY_ROUTES.has(route) && !hasAdminRole(roles)) {
    return FALLBACK_ROUTE;
  }
  return route;
}

function routeFromResponse(response: NotificationsTypes.NotificationResponse): string {
  const data = response.notification.request.content.data as {
    route?: unknown;
    deeplink?: unknown;
    caseId?: unknown;
    notificationType?: unknown;
    messageKey?: unknown;
  } | undefined;
  const deeplink = typeof data?.deeplink === 'string' ? data.deeplink : '';
  // The return notification opens the map on the return outcome, ahead of the morning prompt (#780).
  if (isSmartReturnOutcome(data?.notificationType, deeplink)) {
    return SMART_RETURN_OUTCOME_ROUTE;
  }
  if (deeplink.includes('parkingSession=active') || deeplink === '/map') {
    return '/(main)/(tabs)/map';
  }
  const raw = typeof data?.route === 'string' ? data.route : '';
  // My spots, the profile and one spot, as the in-app list opens them.
  const route = mappedRoute(raw) ?? mappedRoute(deeplink) ?? ownedDeeplinkRoute(deeplink) ?? FALLBACK_ROUTE;
  if (route !== '/(main)/reports') return route;
  // A decision about the user names its case: open that case's appeal (#667).
  return appealRouteFor(data?.caseId) ?? lostPointsRoute(data?.messageKey) ?? route;
}

/** Own entries only: a payload such as "constructor" must not resolve to an inherited member. */
function mappedRoute(key: string): string | undefined {
  return Object.hasOwn(ROUTE_MAP, key) ? ROUTE_MAP[key] : undefined;
}

/**
 * The notification responses (taps) already routed (#686), oldest first. The platform keeps
 * returning the most recent response from `getLastNotificationResponse` to every new subscriber,
 * and may also deliver the response that started the app to the listener. On Android it outlives
 * the process too: a process killed in the background and recreated from Recents gets the same
 * launch intent, which expo-notifications reports as the last response again. So the keys are also
 * kept in `jsonStore` (the last {@link HANDLED_TAPS_LIMIT}), and {@link loadHandledNotificationTaps}
 * reads them back at start.
 */
const HANDLED_TAPS_KEY = 'push-handled-taps';
const HANDLED_TAPS_LIMIT = 20;
let handledResponses: string[] = [];

/**
 * Loads the taps routed by earlier processes (#686). Call it before the first
 * {@link addNotificationTapListener}. Fails soft: unreadable storage reads as no taps.
 */
export async function loadHandledNotificationTaps(): Promise<void> {
  const stored = await readJson<unknown>(HANDLED_TAPS_KEY);
  const persisted = Array.isArray(stored)
    ? stored.filter((key): key is string => typeof key === 'string')
    : [];
  // Taps routed in this process before the load stay, as the newest.
  handledResponses = [
    ...persisted.filter((key) => !handledResponses.includes(key)),
    ...handledResponses,
  ].slice(-HANDLED_TAPS_LIMIT);
}

function rememberHandled(key: string): void {
  handledResponses = [...handledResponses, key].slice(-HANDLED_TAPS_LIMIT);
  void writeJson(HANDLED_TAPS_KEY, handledResponses);
}

function responseKey(response: NotificationsTypes.NotificationResponse): string {
  const { notification } = response;
  return `${notification.request.identifier}@${notification.date}`;
}

function lastNotificationResponse(
  notifications: typeof NotificationsTypes,
): NotificationsTypes.NotificationResponse | null {
  try {
    return notifications.getLastNotificationResponse();
  } catch {
    // Not available in this runtime: there is no tap to replay.
    return null;
  }
}

/**
 * Notification tap handling — fires for taps while running AND for the tap
 * that cold-started the app. The allow-list mapping means a malformed payload
 * can never navigate somewhere unexpected. Each tap is routed once (#686),
 * however often the caller subscribes again, and across restarts once
 * {@link loadHandledNotificationTaps} has run.
 */
export function addNotificationTapListener(onRoute: (route: string) => void): () => void {
  if (!Notifications) return () => {};
  const notifications = Notifications;
  const handle = (response: NotificationsTypes.NotificationResponse) => {
    const key = responseKey(response);
    if (handledResponses.includes(key)) return;
    rememberHandled(key);
    try {
      // So that no later subscriber sees it as new either.
      notifications.clearLastNotificationResponse();
    } catch {
      // Not available in this runtime: the handled set still stops a repeat.
    }
    onRoute(routeFromResponse(response));
  };

  const initial = lastNotificationResponse(notifications);
  if (initial) handle(initial);
  const subscription = notifications.addNotificationResponseReceivedListener(handle);
  return () => subscription.remove();
}

/** Calls `onReceived` when a notification arrives while the app is open. Fails soft. */
export function addNotificationReceivedListener(onReceived: () => void): () => void {
  if (!Notifications) return () => {};
  const subscription = Notifications.addNotificationReceivedListener(() => onReceived());
  return () => subscription.remove();
}

/**
 * Shows the unread count on the app icon where the platform allows it (#686): on iOS once the
 * user allowed badges, and on Android launchers that show badges. `0` clears it. Fails soft.
 */
export async function setAppIconBadgeCount(count: number): Promise<void> {
  if (!Notifications) return;
  try {
    await Notifications.setBadgeCountAsync(Math.max(0, count));
  } catch {
    // No badge in this runtime: the in-app count still shows.
  }
}
