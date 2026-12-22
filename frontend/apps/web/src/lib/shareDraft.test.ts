import type { User } from '@parkio/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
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
