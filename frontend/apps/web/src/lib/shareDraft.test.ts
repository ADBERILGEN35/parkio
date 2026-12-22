import type { User } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { API_BASE, server } from '@/test/server';
import { createTestAppRuntime } from '@/test/utils';
import { dropShareDraft, keepShareDraft, keptShareDraft } from './shareDraft';

const user = (id: string): User => ({ id, email: `${id}@example.test`, status: 'ACTIVE', roles: ['USER'] });
const OWNER = 'account-1';

describe('the share details kept over an ended session (D-P19)', () => {
  let runtime: WebAppRuntime;
  const auth = () => runtime.authStore.getState();

  beforeEach(() => {
    window.sessionStorage.clear();
    runtime = createTestAppRuntime();
    auth().setSession('test-access-token', user(OWNER));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    runtime.dispose();
    window.sessionStorage.clear();
  });

  /** The session ends from outside, as the wizard is told, and the wizard keeps its details. */
  function keepOverEndedSession() {
    auth().clearSession({ endedElsewhere: true });
    keepShareDraft(OWNER, { description: 'Near the gate' });
  }

  it('waits for the account that wrote it', () => {
    keepOverEndedSession();

    expect(keptShareDraft(OWNER)).toEqual({ description: 'Near the gate' });
    auth().setSession('test-access-token', user(OWNER));
    expect(keptShareDraft(OWNER)).toEqual({ description: 'Near the gate' });
  });

  it('is gone from the browser as soon as another account signs in, before any page opens', () => {
    keepOverEndedSession();
    expect(keptShareDraft('account-2')).toBeNull();

    auth().setSession('test-access-token', user('account-2'));

    expect(window.sessionStorage).toHaveLength(0);
    auth().setSession('test-access-token', user(OWNER));
    expect(keptShareDraft(OWNER)).toBeNull();
  });

  it('is dropped when another account is restored into the tab', () => {
    keepOverEndedSession();

    auth().restoreSession(auth().sessionEpoch, 'test-access-token', user('account-2'));

    expect(window.sessionStorage).toHaveLength(0);
  });

  it('is dropped when its account signs out, or is signed out for another account', () => {
    keepOverEndedSession();
    auth().setSession('test-access-token', user(OWNER));
    auth().clearSession();
    expect(window.sessionStorage).toHaveLength(0);

    auth().setSession('test-access-token', user(OWNER));
    keepShareDraft(OWNER, { description: 'Near the gate' });
    auth().clearSession({ forAnotherAccount: true });
    expect(window.sessionStorage).toHaveLength(0);
  });

  describe('and a sign-out in another tab', () => {
    const PENDING = 'parkio.signOutPending';
    let otherTab: WebAppRuntime;

    beforeEach(() => {
      window.localStorage.clear();
      server.use(http.post(`${API_BASE}/auth/logout`, () => new HttpResponse(null, { status: 204 })));
      otherTab = createTestAppRuntime();
      otherTab.authStore.getState().setSession('test-access-token', user(OWNER));
      // As the wizard does it: the session ends, and it offers what was entered.
      runtime.authStore.subscribe((state, previous) => {
        if (previous.user && !state.user) keepShareDraft(previous.user.id, { description: 'Near the gate' });
      });
    });
    afterEach(() => {
      otherTab.dispose();
      window.localStorage.clear();
    });

    /** The browser tells the other tabs of a change in the shared storage; jsdom has one tab. */
    const tellOfSignOut = (newValue: string | null) =>
      window.dispatchEvent(new StorageEvent('storage', { key: PENDING, newValue }));

    it('is not kept when its account signs out there', async () => {
      // The server answers after this tab has heard of it; the tests below have the other order.
      let answer = () => {};
      const heard = new Promise<void>((resolve) => (answer = resolve));
      server.use(
        http.post(`${API_BASE}/auth/logout`, async () => {
          await heard;
          return new HttpResponse(null, { status: 204 });
        }),
      );
      const signedOut = otherTab.authSession.logout();

      await vi.waitFor(() => expect(auth().user).toBeNull());
      expect(window.localStorage.getItem(PENDING)).not.toBeNull();
      answer();
      expect(auth().sessionEndedElsewhere).toBe(true);
      expect(window.sessionStorage).toHaveLength(0);
      await signedOut;
    });

    it('is not kept either when this tab slept until the server had confirmed the sign-out', () => {
      tellOfSignOut('sign-out-1');
      tellOfSignOut(null);
      auth().clearSession({ endedElsewhere: true });
      expect(window.sessionStorage).toHaveLength(0);
    });

    it('is dropped when the news of the sign-out comes after the end of the session', () => {
      auth().clearSession({ endedElsewhere: true });
      expect(keptShareDraft(OWNER)).not.toBeNull();

      tellOfSignOut('sign-out-1');
      expect(window.sessionStorage).toHaveLength(0);
    });

    it('is kept again over a session that ends after the next sign-in', () => {
      tellOfSignOut('sign-out-1');
      auth().clearSession({ endedElsewhere: true });
      auth().setSession('test-access-token', user(OWNER));

      auth().clearSession({ endedElsewhere: true });
      expect(keptShareDraft(OWNER)).toEqual({ description: 'Near the gate' });
    });
  });

  it('is dropped by a sign-out on the page that waits for the session to come back', async () => {
    window.localStorage.clear();
    server.use(http.post(`${API_BASE}/auth/logout`, () => new HttpResponse(null, { status: 204 })));
    keepOverEndedSession();
    const reloaded = createTestAppRuntime(undefined, undefined, { bootstrapPending: true });
    reloaded.authStore.getState().markRestorePending(true);
    expect(keptShareDraft(OWNER)).not.toBeNull();

    await reloaded.authSession.logout();

    expect(window.sessionStorage).toHaveLength(0);
    reloaded.dispose();
    window.localStorage.clear();
  });

  it('is no draft when it cannot be read, and never fails where the browser blocks the storage', () => {
    window.sessionStorage.setItem('parkio.shareDraft', '{not json');
    expect(keptShareDraft(OWNER)).toBeNull();
    window.sessionStorage.setItem('parkio.shareDraft', '"text"');
    expect(keptShareDraft(OWNER)).toBeNull();
    auth().setSession('test-access-token', user('account-2'));
    expect(window.sessionStorage).toHaveLength(0);

    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('Access is denied for this document.', 'SecurityError');
    });
    expect(() => keepShareDraft(OWNER, {})).not.toThrow();
    expect(keptShareDraft(OWNER)).toBeNull();
    expect(() => dropShareDraft()).not.toThrow();
    expect(() => auth().setSession('test-access-token', user('account-3'))).not.toThrow();
  });
});
