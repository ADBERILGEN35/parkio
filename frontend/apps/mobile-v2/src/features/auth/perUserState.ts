import { useShareDraftStore } from '@/features/share/state/shareDraftStore';
import { usePlaceJustLeftStore } from '@/features/share/placeJustLeftStore';
import { useShareSessionStore } from '@/features/share/shareSessionStore';
import { useShareSheetStore } from '@/features/share/shareSheetStore';
import { clearRecentSearches } from '@/features/map/recentSearchesStorage';
import { forgetParkedCarCopy } from '@/features/parking/parkedCarCopy';
import { useAuthStore } from '@/state/authStore';
import { useAssistantDestinationStore } from '@/features/smart-parking-assistant/assistantStore';
import { forgetAuthEmail } from '@/features/auth/knownEmail';
import { forgetVerificationResends } from '@/features/auth/verificationResend';
import { readJson, removeJson, writeJson } from '@/services/jsonStore';
import { resetProductAnalyticsIdentity } from '@/services/productAnalytics';
import { dismissDeliveredNotifications } from '@/services/pushNotifications';

/**
 * Local state one account leaves on the device, which the next account on a shared phone must
 * never see (#685): the share draft (photo, location, text), recent searches, the assistant's
 * destination, the Smart Return prompt marker, the share flow's open sheet and session, the place
 * the driver just left, and the address the auth forms remember (with its resend wait). Also the
 * copy of the running parking record, the notifications delivered to the tray, and the analytics
 * consent: it belongs to the person who gave it, so the next one is asked again before anything is
 * collected.
 *
 * Device preferences are not per user and stay: locale, appearance, onboarding and the
 * municipal map filters.
 */
const OWNER_KEY = 'per-user-owner';
/** Written by the map screen when today's Smart Return prompt was shown. */
const SMART_RETURN_PROMPT_SHOWN_KEY = 'sr-prompt-shown';

/** An older version kept the name and address of a sign-up here until the first sign-in. */
const OLD_SIGN_UP_KEY = 'pending-profile';

/** Clears every per-user store, in memory and on disk. */
export async function clearPerUserState(): Promise<void> {
  useShareSheetStore.getState().close();
  useShareSessionStore.getState().end();
  usePlaceJustLeftStore.getState().forget();
  useAssistantDestinationStore.getState().clearDestination();
  forgetAuthEmail();
  forgetVerificationResends();
  await Promise.all([
    useShareDraftStore.getState().cancelAndClear(),
    clearRecentSearches(),
    forgetParkedCarCopy(),
    removeJson(SMART_RETURN_PROMPT_SHOWN_KEY),
    removeJson(OWNER_KEY),
    bestEffort(() => dismissDeliveredNotifications()),
    bestEffort(() => resetProductAnalyticsIdentity()),
  ]);
}

/** A step whose failure (an unavailable native module, say) never stops the rest of the clean-up. */
async function bestEffort(step: () => Promise<void>): Promise<void> {
  try {
    await step();
  } catch {
    // Nothing else depends on it.
  }
}

/**
 * Called before `userId`'s session is adopted. State another account left behind is cleared
 * first, including state whose session ended without a sign-out (e.g. a revoked refresh token).
 * The same account signing back in keeps its own draft.
 */
export async function claimPerUserState(userId: string): Promise<void> {
  const owner = await readJson<{ userId?: unknown }>(OWNER_KEY);
  if (owner?.userId !== userId) {
    await clearPerUserState();
  }
  await removeJson(OLD_SIGN_UP_KEY);
  await writeJson(OWNER_KEY, { userId });
}

let stopAccountLeaveWatch: (() => void) | null = null;

/**
 * The person leaves the account in more ways than a sign-out: the server can end the session
 * (expired or revoked refresh token, a keystore that cannot keep the rotated one; every such path
 * goes through clearSession(), which bumps sessionEpoch), or suspend the account. Each of them
 * clears the delivered notifications, the copy of the running parking record and the place just left
 * (session end only), and resets the analytics identity and consent, as the web does when an account
 * is left, so nothing the next person does on this phone is attributed to, or collected under the
 * consent of, the one who left. Installs once.
 */
export function watchAccountLeaves(): void {
  stopAccountLeaveWatch ??= useAuthStore.subscribe((state, previous) => {
    const sessionEnded = state.sessionEpoch !== previous.sessionEpoch && state.status === 'anonymous';
    const suspended = state.status === 'suspended' && previous.status !== 'suspended';
    if (sessionEnded) {
      void bestEffort(() => dismissDeliveredNotifications());
      void forgetParkedCarCopy();
      usePlaceJustLeftStore.getState().forget();
    }
    if (sessionEnded || suspended) void bestEffort(() => resetProductAnalyticsIdentity());
  });
}

export function __stopAccountLeaveWatchForTests(): void {
  stopAccountLeaveWatch?.();
  stopAccountLeaveWatch = null;
}
