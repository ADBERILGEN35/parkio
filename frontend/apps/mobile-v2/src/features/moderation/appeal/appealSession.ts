import { useCallback, useEffect, useRef, useState } from 'react';
import { isParkioApiError, type ParkioApiError } from '@parkio/api-client';
import type { AppealSessionRequest, CaseAboutMe } from '@parkio/types';
import type { Translator } from '@/i18n/LocaleProvider';
import { describeApiError, type FriendlyApiError } from '@/lib/apiErrors';
import { appealApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { detachedError } from './detachedError';

/**
 * An open appeal session. Its token lives in this state only: not in storage, not in the query
 * client, never the app's session.
 */
export interface OpenAppealSession {
  readonly token: string;
  /** When the token stops working, if the server said. */
  readonly expiresAt: number | null;
}

/**
 * Why there is no session to use any more:
 * - `ended`: the token expired; the password opens a new one.
 * - `unavailable`: the appeal cannot be used now (a gateway without it, or with it turned off).
 * - `statusChanged`: the account is no longer suspended (or is gone): only sign-in can tell more.
 * - `notSuspended`: the account is active again (409 ACCOUNT_NOT_SUSPENDED): sign in.
 */
export type AppealSessionEnd = 'ended' | 'unavailable' | 'statusChanged' | 'notSuspended';

/**
 * What a failed call made with the appeal token means for the session; null when the session is
 * fine and the failure belongs to that call (a 403, a 503, a dropped connection).
 *
 * 401 TOKEN_REVOKED: the live account status is not SUSPENDED any more. 401 INVALID_TOKEN: the token
 * expired, unless it was refused at its first use, which means the gateway does not accept appeal
 * tokens (feature turned off). Any other 401 comes from a gateway that does not know appeal tokens.
 */
export function appealSessionEnd(
  error: unknown,
  { expiresAt, used, now }: { expiresAt: number | null; used: boolean; now: number },
): AppealSessionEnd | null {
  if (!isParkioApiError(error) || error.status !== 401) return null;
  if (error.code === 'TOKEN_REVOKED') return 'statusChanged';
  if (error.code === 'INVALID_TOKEN' && (used || (expiresAt !== null && now >= expiresAt))) return 'ended';
  return 'unavailable';
}

/**
 * The text for a refused `POST /auth/appeal-session`, or null for the sign-in text of the shared
 * catalogue (wrong password, unverified address, too many attempts). A 401 other than
 * INVALID_CREDENTIALS comes from a gateway that does not offer the appeal yet: "try again later",
 * never "wrong password".
 */
export function appealSessionRefusal(error: ParkioApiError, t: Translator): string | null {
  if (error.status === 401) {
    return error.code === 'INVALID_CREDENTIALS' ? null : t('auth.suspended.appeal.unavailable');
  }
  if (error.status === 403) {
    if (error.code === 'ACCOUNT_NOT_VERIFIED') return null;
    if (error.code === 'USER_NOT_ACTIVE' || error.code === 'ACCOUNT_NOT_ACTIVE') {
      // Banned, or being erased: there is no appeal in the app for such an account.
      return t('auth.suspended.appeal.notAppealable');
    }
    return t('auth.suspended.appeal.unavailable');
  }
  if (error.status === 400 || error.status === 429) return null;
  return t('auth.suspended.appeal.unavailable');
}

/** A refused opening in words: this flow's own, or the shared catalogue's (sign-in, waits, network). */
export function describeAppealSessionRefusal(error: unknown, t: Translator): FriendlyApiError {
  if (isParkioApiError(error)) {
    const own = appealSessionRefusal(error, t);
    if (own !== null) return { message: own, traceId: error.traceId || null, code: error.code };
  }
  return describeApiError(error, t);
}

function parseInstant(value: string | null): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

/**
 * The suspended account's appeal session: the password opens it, and the token it gives reads the
 * decisions about the account and files an appeal, nothing else.
 *
 * The opening is a plain call, not a query-client mutation: a mutation would keep the address and
 * the password (its variables, and the request inside its error) and the token (its result) in the
 * client's cache for minutes after the screen has used them, also after a sign-out. Here the
 * password lives only in the call, the token only in this state, and a failure only as its
 * detached copy (status, code, trace id). The token is dropped when the app signs out or signs
 * in, and with the screen.
 */
export function useAppealSession() {
  const [session, setSession] = useState<OpenAppealSession | null>(null);
  const [end, setEnd] = useState<AppealSessionEnd | null>(null);
  // The address the session was opened with, so that a new session asks for the password only.
  const [email, setEmail] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<Error | null>(null);
  // Whether the token has worked once: a later INVALID_TOKEN then means it has expired.
  const used = useRef(false);
  // The current opening: an answer to an earlier one, or one that arrives after the session was
  // dropped, counts for nothing.
  const generation = useRef(0);

  const open = useCallback((request: AppealSessionRequest) => {
    const current = ++generation.current;
    setEmail(request.email);
    setEnd(null);
    setOpenError(null);
    setOpening(true);
    appealApi.startAppealSession(request).then(
      (response) => {
        if (current !== generation.current) return;
        setOpening(false);
        if (!response.accessToken) {
          setEnd('unavailable');
          return;
        }
        used.current = false;
        setSession({ token: response.accessToken, expiresAt: parseInstant(response.accessTokenExpiresAt) });
      },
      (error: unknown) => {
        if (current !== generation.current) return;
        setOpening(false);
        if (isParkioApiError(error) && error.status === 409 && error.code === 'ACCOUNT_NOT_SUSPENDED') {
          // Said by `end`, not as an error of the form.
          setEnd('notSuspended');
          return;
        }
        setOpenError(detachedError(error));
      },
    );
  }, []);

  /** Drops the session and anything on its way: after a sign-out or a sign-in. */
  const close = useCallback(() => {
    generation.current += 1;
    used.current = false;
    setSession(null);
    setOpening(false);
    setOpenError(null);
    setEnd(null);
  }, []);

  // A sign-out (the epoch moves) or a new session (the generation moves) ends the appeal session.
  useEffect(
    () =>
      useAuthStore.subscribe((state, previous) => {
        if (state.sessionEpoch !== previous.sessionEpoch || state.sessionGeneration !== previous.sessionGeneration) {
          close();
        }
      }),
    [close],
  );

  // With the screen: an answer still on its way opens nothing.
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  const tokenWorked = useCallback(() => {
    used.current = true;
  }, []);

  /** Ends the session after a failed call with its token; false when the failure is not about it. */
  const endAfter = useCallback(
    (error: unknown): boolean => {
      const reason = appealSessionEnd(error, {
        expiresAt: session?.expiresAt ?? null,
        used: used.current,
        now: Date.now(),
      });
      if (reason === null) return false;
      generation.current += 1;
      setSession(null);
      setOpenError(null);
      setEnd(reason);
      return true;
    },
    [session],
  );

  return { session, end, email, open, opening, openError, tokenWorked, endAfter };
}

export type AppealSessionControls = ReturnType<typeof useAppealSession>;

interface DecisionsState {
  readonly data?: CaseAboutMe[];
  readonly error?: unknown;
  readonly loading: boolean;
}

/**
 * The decisions about the account, read with the appeal token. Kept in this state, not in the
 * query cache: they belong to a session the app does not have, and leave with the screen. A failed
 * read is kept only as its detached copy: the request inside the error carries the token.
 */
export function useAppealDecisions(appealSession: OpenAppealSession, controls: AppealSessionControls) {
  const [state, setState] = useState<DecisionsState>({ loading: true });
  const [attempt, setAttempt] = useState(0);
  const { tokenWorked, endAfter } = controls;
  const latest = useRef({ tokenWorked, endAfter });
  useEffect(() => {
    latest.current = { tokenWorked, endAfter };
  });

  // Starts loading (initial state) and runs again on reload(), which marks the state as loading.
  useEffect(() => {
    const controller = new AbortController();
    appealApi.getCasesAboutMe(appealSession.token, { signal: controller.signal }).then(
      (data) => {
        if (controller.signal.aborted) return;
        latest.current.tokenWorked();
        setState({ data, loading: false });
      },
      (error: unknown) => {
        if (controller.signal.aborted || latest.current.endAfter(error)) return;
        setState((previous) => ({ data: previous.data, error: detachedError(error), loading: false }));
      },
    );
    return () => controller.abort();
  }, [appealSession.token, attempt]);

  const reload = useCallback(() => {
    // The list on screen stays while it is read again; an earlier failure is forgotten.
    setState((previous) => ({ data: previous.data, loading: true }));
    setAttempt((count) => count + 1);
  }, []);
  return { ...state, reload };
}
