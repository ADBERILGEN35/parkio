import { useEffect } from 'react';
import type { TranslationKey } from '@/i18n/translations';
import type { AuthStatus } from '@/state/authStore';

/**
 * Contextual AuthGate intents for anonymous → sign-in membership prompts.
 * Wave 3: facility-detail, municipal-hidden, community-teaser.
 * Wave 4+: contribute.
 * Google Maps: external directions handoff (public facility lat/lng only).
 */
export type AuthGateIntent =
  | 'facility-detail'
  | 'municipal-hidden'
  | 'community-teaser'
  | 'contribute'
  | 'google-maps';

/** Non-sensitive resume metadata (never hide private coordinates/IDs). */
export interface AuthGateResumeMeta {
  /** `spot-link` has no dialog: a shared spot link led to the sign-in by itself (MB-6). */
  intent: AuthGateIntent | 'spot-link';
  /** The spot of the pressed link; the server decides after the sign-in who may see it. */
  spotId?: string;
  /** Public municipal facility id only — already visible anonymously. */
  facilityId?: string;
  /**
   * Validated public facility coordinates for google-maps resume only.
   * Never store an arbitrary URL or user-controlled scheme.
   */
  latitude?: number;
  longitude?: number;
}

let pending: AuthGateResumeMeta | null = null;

export function setPendingAuthGateIntent(meta: AuthGateResumeMeta): void {
  pending = meta;
}

export function peekPendingAuthGateIntent(): AuthGateResumeMeta | null {
  return pending;
}

export function consumePendingAuthGateIntent(): AuthGateResumeMeta | null {
  const next = pending;
  pending = null;
  return next;
}

export function clearPendingAuthGateIntent(): void {
  pending = null;
}

/** The address behind a shared spot link, and nothing else. */
const SPOT_PAGE = /^\/spots\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;

/**
 * A spot link opened without a session leads to the sign-in or to the waiting screen; like the web,
 * the app opens the spot once somebody is signed in. The spot on screen ends the wish, so that the
 * next start leads to the map again.
 */
export function useSpotLinkAfterSignIn(status: AuthStatus, pathname: string): void {
  useEffect(() => {
    const spotId = SPOT_PAGE.exec(pathname)?.[1];
    if (!spotId) return;
    if (status === 'anonymous' || status === 'restorePending') {
      pending = { intent: 'spot-link', spotId };
    } else if (status === 'authenticated' && pending?.intent === 'spot-link') {
      pending = null;
    }
  }, [status, pathname]);
}

export function authGateTitleKey(intent: AuthGateIntent): TranslationKey {
  switch (intent) {
    case 'facility-detail':
      return 'authGate.facilityDetail.title';
    case 'municipal-hidden':
      return 'authGate.municipalHidden.title';
    case 'community-teaser':
      return 'authGate.community.title';
    case 'contribute':
      return 'authGate.contribute.title';
    case 'google-maps':
      return 'authGate.googleMaps.title';
  }
}

export function authGateBodyKey(intent: AuthGateIntent): TranslationKey {
  switch (intent) {
    case 'facility-detail':
      return 'authGate.facilityDetail.body';
    case 'municipal-hidden':
      return 'authGate.municipalHidden.body';
    case 'community-teaser':
      return 'authGate.community.body';
    case 'contribute':
      return 'authGate.contribute.body';
    case 'google-maps':
      return 'authGate.googleMaps.body';
  }
}
