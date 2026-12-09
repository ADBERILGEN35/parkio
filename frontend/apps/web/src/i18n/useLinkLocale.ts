import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { AuthState } from '@/auth/auth-store';
import { useAuthStore } from '@/auth/store';
import { writeStoredLocale } from './locale-storage';
import { localeFromSearchParam } from './localeFromSearchParam';
import { useLocaleStore } from './localeStore';

/**
 * Who a link's `?lang=` would speak for:
 * - `restoring`: the page load has not yet learned whether a session exists. A signed-in user's
 *   new tab or reload starts here, so nothing may be stored yet.
 * - `signed-out`: a settled visitor without a session. The link language is their choice.
 * - `session`: a session (also a restricted one). The account's language is the source.
 */
export type LinkLocalePhase = 'restoring' | 'signed-out' | 'session';

export function linkLocalePhase(state: Pick<AuthState, 'lifecycle' | 'bootstrapPending'>): LinkLocalePhase {
  if (state.bootstrapPending || state.lifecycle === 'bootstrapping') return 'restoring';
  return state.lifecycle === 'anonymous' ? 'signed-out' : 'session';
}

export function useLinkLocalePhase(): LinkLocalePhase {
  return useAuthStore(linkLocalePhase);
}

/**
 * Applies `?lang=` (tr|en) from an auth e-mail link as the UI language. Signed out, like a manual
 * switch, it also updates `<html lang>` and the stored preference. While the session restore is
 * still pending it is only shown, not stored, and decided once the restore settles: signed out it
 * is stored then, with a session the account's language replaces it (`LocaleBootstrap`). With a
 * session nothing changes. An unknown value is ignored (CL-F21).
 */
export function useLinkLocale(): void {
  const [searchParams] = useSearchParams();
  const phase = useLinkLocalePhase();
  const setLocale = useLocaleStore((s) => s.setLocale);
  const showWithoutStoring = useLocaleStore((s) => s.showWithoutStoring);

  useEffect(() => {
    const linkLocale = localeFromSearchParam(searchParams.get('lang'));
    if (!linkLocale) return;
    if (phase === 'signed-out') {
      // Stored even when the restore already shows it: `setLocale` skips a language on screen.
      writeStoredLocale(linkLocale);
      setLocale(linkLocale);
    } else if (phase === 'restoring') {
      showWithoutStoring(linkLocale);
    }
  }, [phase, searchParams, setLocale, showWithoutStoring]);
}
