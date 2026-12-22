import { act, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { createWebQueryClient } from '@/providers/query-client';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs, withLocale } from '@/test/utils';
import { AccountCard } from './AccountCard';

let runtime: WebAppRuntime;
let asked: number;

function answerStatus(...answers: (() => Response)[]) {
  server.use(
    http.get(`${API_BASE}/account/deletion-status`, () => {
      const answer = answers[Math.min(asked, answers.length - 1)];
      asked += 1;
      return answer();
    }),
  );
}
const offered = () => HttpResponse.json({ erasureRequestId: null, status: 'NONE' });
const switchedOff = () =>
  HttpResponse.json(apiErrorBody('ACCOUNT_ERASURE_DISABLED', 'Server message.'), { status: 403 });

/** With the app's own query rules: a retry or a refetch would show here. */
async function visitProfile() {
  renderWithProviders(
    <Routes>
      <Route path="/profile" element={<AccountCard />} />
      <Route path="/map" element={<div>Map page</div>} />
    </Routes>,
    { runtime, initialEntries: ['/profile'] },
  );
  await waitFor(() => expect(asked).toBe(1));
  await settle();
}
const settle = (ms = 100) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
/** What makes the app's other queries ask again when their data is old or missing. */
async function returnToTheTab() {
  act(() => {
    window.dispatchEvent(new Event('visibilitychange'));
  });
  await settle();
}
async function reconnect() {
  act(() => {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  });
  await settle();
}
const entry = () => screen.queryByRole('link', { name: 'Delete account' });

beforeEach(() => {
  asked = 0;
  runtime = createTestAppRuntime(createWebQueryClient());
  signInAs(runtime, ['USER']);
  server.use(http.get(`${API_BASE}/users/me`, () => new HttpResponse(null, { status: 404 })));
});

describe('AccountCard, the way to the account deletion', () => {
  it('is the last thing on the card when the server offers deletion', async () => {
    answerStatus(offered);
    await visitProfile();

    const link = await screen.findByRole('link', { name: 'Delete account' });
    expect(link).toHaveAttribute('href', '/delete-account');
    const controls = [...document.querySelectorAll('a[href], button, input')];
    expect(controls.at(-1)).toBe(link);
  });

  it('has its Turkish name', async () => {
    await withLocale('tr');
    answerStatus(offered);
    await visitProfile();

    expect(screen.getByRole('link', { name: 'Hesabı sil' })).toBeInTheDocument();
  });

  it('is not there while deletion is switched off: no message, no log entry, one question', async () => {
    const logged = (['error', 'warn', 'info', 'log'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    answerStatus(switchedOff);
    await visitProfile();
    await returnToTheTab();
    await reconnect();

    expect(entry()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body).not.toHaveTextContent(/delet/i);
    expect(asked).toBe(1);
    for (const log of logged) {
      expect(log).not.toHaveBeenCalled();
      log.mockRestore();
    }
  });

  it.each([
    { name: 'a server failure', failed: () => HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'x'), { status: 500 }) },
    { name: 'no connection', failed: () => HttpResponse.error() },
    { name: 'a server without the endpoint', failed: () => new HttpResponse(null, { status: 404 }) },
  ])('is not there after $name, and the next visit asks again', async ({ failed }) => {
    answerStatus(failed, offered);
    await visitProfile();

    expect(entry()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(asked).toBe(1);

    await act(async () => runtime.router.navigate('/map'));
    await act(async () => runtime.router.navigate('/profile'));

    expect(await screen.findByRole('link', { name: 'Delete account' })).toBeInTheDocument();
    expect(asked).toBe(2);
  });

  it.each([
    { event: 'a second, when a query is repeated', happen: () => settle(1_300) },
    { event: 'a return to the tab', happen: returnToTheTab },
    { event: 'a reconnect', happen: reconnect },
  ])('is not asked for again by itself after a failure and $event', async ({ happen }) => {
    answerStatus(() => HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'x'), { status: 500 }), offered);
    await visitProfile();

    await happen();

    expect(asked).toBe(1);
    expect(entry()).toBeNull();
  });
});
