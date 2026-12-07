import type { ParkioLocale } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, signInAs, withLocale } from '@/test/utils';
import { performLogout } from './logout';
import type { AuthSession } from './session';

function sessionWhoseLogout(backendSucceeded: boolean): AuthSession {
  return { logout: vi.fn(async () => ({ backendSucceeded })) } as unknown as AuthSession;
}

afterEach(() => {
  vi.restoreAllMocks();
});

// #672 (AUTH-07): the failed-logout warning comes from the active locale.
describe('performLogout', () => {
  it.each<[ParkioLocale, string]>([
    ['tr', 'Sunucuya ulaşılamadı, ancak bu tarayıcıdan çıkış yapıldı.'],
    ['en', 'Could not reach the server, but this browser was signed out.'],
  ])('warns in the active locale (%s) when the server did not confirm the sign-out', async (locale, expected) => {
    await withLocale(locale);
    const warn = vi.spyOn(toast, 'showWarning').mockImplementation(() => undefined);

    const { confirmed } = await performLogout(sessionWhoseLogout(false));
    await confirmed;

    expect(warn).toHaveBeenCalledWith(expected);
  });

  it('does not warn when the server confirmed the sign-out', async () => {
    const warn = vi.spyOn(toast, 'showWarning').mockImplementation(() => undefined);

    const { confirmed } = await performLogout(sessionWhoseLogout(true));
    await confirmed;

    expect(warn).not.toHaveBeenCalled();
  });

  // With no refresh cookie (e.g. after a refused login) the server answers logout with 401: there
  // is nothing to revoke, so this is not "Could not reach the server".
  it('does not warn when the server has no session to revoke (401)', async () => {
    const warn = vi.spyOn(toast, 'showWarning').mockImplementation(() => undefined);
    server.use(
      http.post(`${API_BASE}/auth/logout`, () =>
        HttpResponse.json(apiErrorBody('INVALID_REFRESH_TOKEN', 'No refresh cookie.'), {
          status: 401,
        }),
      ),
    );
    const runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);

    const { confirmed } = await performLogout(runtime.authSession);
    await confirmed;

    expect(warn).not.toHaveBeenCalled();
    expect(runtime.authStore.getState().lifecycle).toBe('anonymous');
    runtime.dispose();
  });

  // #735: the server's revoke can wait for a refresh in flight in any tab. The tab is signed out at
  // once, so the caller's own steps (a toast, the way to sign-in) must not wait for that answer.
  it('signs this tab out without waiting for the server', async () => {
    const warn = vi.spyOn(toast, 'showWarning').mockImplementation(() => undefined);
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.post(`${API_BASE}/auth/logout`, async () => {
        await answered;
        return HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Down.'), { status: 503 });
      }),
    );
    const runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    let returned = false;
    const performing = performLogout(runtime.authSession).then((performed) => {
      returned = true;
      return performed;
    });

    try {
      await vi.waitFor(() => expect(returned).toBe(true));
      expect(runtime.authStore.getState().lifecycle).toBe('anonymous');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      answer();
    }
    await (await performing).confirmed;
    expect(warn).toHaveBeenCalledWith('Could not reach the server, but this browser was signed out.');
    runtime.dispose();
  });
});
