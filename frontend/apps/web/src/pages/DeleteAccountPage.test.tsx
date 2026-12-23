import { accountDeletionTexts, type ParkioLocale, type User } from '@parkio/types';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { http, HttpResponse } from 'msw';
import { I18nextProvider } from 'react-i18next';
import { RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRuntimeProvider } from '@/app/AppRuntimeProvider';
import type { WebAppRuntime } from '@/app/runtime';
import { SessionQueryCacheSync } from '@/data/SessionQueryCacheSync';
import i18n from '@/i18n';
import { guardShareDraft, keepShareDraft, keptShareDraft } from '@/lib/shareDraft';
import * as toast from '@/lib/toast';
import { DisposeTestRuntime } from '@/test/DisposeTestRuntime';
import { failNextRead, pressRetry } from '@/test/failedRead';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntimeWithAppRouter, createTestQueryClient, signInAs, withLocale } from '@/test/utils';

vi.mock('@/pages/ProfilePage', () => ({ ProfilePage: () => <h1>Profile page stub</h1> }));
vi.mock('@/pages/MapPage', () => ({ MapPage: () => <h1>Map page stub</h1> }));
vi.mock('@/pages/PublicExplorePage', () => ({ PublicExplorePage: () => <h1>Explore page stub</h1> }));
// The share form with something entered: it holds back a change of page, and keeps its details when the
// server ends the session, both as UploadPage does.
vi.mock('@/pages/UploadPage', async () => {
  const { useEffect } = await import('react');
  const { useAuthStoreApi } = await import('@/auth/store');
  const { useUnsavedChangesGuard } = await import('@/hooks/useUnsavedChangesGuard');
  const draft = await import('@/lib/shareDraft');
  return {
    UploadPage: () => {
      const authStore = useAuthStoreApi();
      useUnsavedChangesGuard({ when: true });
      useEffect(
        () =>
          authStore.subscribe((state, previous) => {
            if (previous.user && !state.user && state.sessionEndedElsewhere) {
              draft.keepShareDraft(previous.user.id, { note: 'typed' });
            }
          }),
        [authStore],
      );
      return <h1>Share page stub</h1>;
    },
  };
});

const en = accountDeletionTexts('en');
const PASSWORD = 'Testtest-1A';
const running = { erasureRequestId: '00000000-0000-4000-8000-000000000002', status: 'IN_PROGRESS' };
const nextUser: User = {
  id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
  email: 'other@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};

const refusal = (status: number, code: string, headers?: Record<string, string>) => () =>
  HttpResponse.json(apiErrorBody(code, 'Server message.'), { status, headers });
const accepted = () => HttpResponse.json(running, { status: 202 });
const lost = () => HttpResponse.error();
const wrongPassword = refusal(400, 'CURRENT_PASSWORD_INCORRECT');

let runtime: WebAppRuntime;
let stopGuard: () => void;
/** Sign-outs of this browser that the server was asked for. */
let revokes: number;
/** Every page address the router showed. */
let visited: string[];
let sentPasswords: unknown[];
let sentCredentials: RequestCredentials[];

/** Answers the deletion requests in turn; the last answer goes on. */
function answerDeletion(...answers: (() => Response | Promise<Response>)[]) {
  let next = 0;
  server.use(
    http.delete(`${API_BASE}/account`, async ({ request }) => {
      sentPasswords.push(((await request.json()) as { password: unknown }).password);
      sentCredentials.push(request.credentials);
      const answer = answers[Math.min(next, answers.length - 1)];
      next += 1;
      return answer();
    }),
  );
}

/** An answer that waits for `release`. */
function held(answer: () => Response) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    answer: async () => {
      await released;
      return answer();
    },
    release: async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 200));
    },
  };
}

function open(entry: string | { pathname: string; state: unknown } = '/delete-account', { signedIn = true } = {}) {
  runtime = createTestAppRuntimeWithAppRouter(createTestQueryClient(), [entry]);
  stopGuard = guardShareDraft(runtime.authStore);
  if (signedIn) signInAs(runtime, ['USER']);
  visited = [runtime.router.state.location.pathname];
  runtime.router.subscribe((state) => visited.push(state.location.pathname));
  return render(
    <I18nextProvider i18n={i18n}>
      <AppRuntimeProvider runtime={runtime}>
        <DisposeTestRuntime runtime={runtime} />
        <QueryClientProvider client={runtime.queryClient}>
          <SessionQueryCacheSync />
          <RouterProvider router={runtime.router} useTransitions={false} />
        </QueryClientProvider>
      </AppRuntimeProvider>
    </I18nextProvider>,
  );
}

const path = () => runtime.router.state.location.pathname;
const submitButton = () => screen.findByRole('button', { name: en.submit });
// The field's label also holds its message, once there is one.
const passwordField = () => screen.getByLabelText(new RegExp(`^${en.passwordLabel}`));

const accountId = () => runtime.authStore.getState().user!.id;

/** Another request of the app is the first to be told that the server has ended the session. */
async function findSessionEnded() {
  server.use(http.get(`${API_BASE}/users/me/stats`, refusal(401, 'TOKEN_REVOKED')));
  await runtime.sdk.usersApi.getMyStats().catch(() => undefined);
}

async function askForDeletion(password = PASSWORD) {
  const user = userEvent.setup();
  const button = await submitButton();
  if (password) await user.type(passwordField(), password);
  await user.click(button);
  return user;
}

beforeEach(() => {
  revokes = 0;
  sentPasswords = [];
  sentCredentials = [];
  vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
  vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
  server.use(
    http.get(`${API_BASE}/account/deletion-status`, () =>
      HttpResponse.json({ erasureRequestId: null, status: 'NONE' }),
    ),
    http.get(`${API_BASE}/notifications/me/unread-count`, () => HttpResponse.json({ count: 0 })),
    http.post(`${API_BASE}/auth/logout`, () => {
      revokes += 1;
      return HttpResponse.json({ revoked: true });
    }),
    http.post(`${API_BASE}/auth/refresh-token`, refusal(401, 'INVALID_REFRESH_TOKEN')),
  );
});

afterEach(() => {
  stopGuard();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('the account deletion page', () => {
  it.each<ParkioLocale>(['tr', 'en'])('says what is deleted, what stays and what happens, before the password (%s)', async (locale) => {
    await withLocale(locale);
    const texts = accountDeletionTexts(locale);
    open();

    await screen.findByRole('button', { name: texts.submit });
    expect(screen.getByRole('heading', { level: 1, name: texts.title })).toBeInTheDocument();
    const page = screen.getByRole('main').textContent ?? '';
    const order = [
      texts.goneTitle, texts.goneProfile, texts.goneParking, texts.gonePhotos, texts.gonePoints,
      texts.staysTitle, texts.staysSpots, texts.effectTitle, texts.effect, texts.passwordLabel, texts.submit,
    ].map((text) => page.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Which account it is about: a browser can hold any of the visitor's.
    expect(page).toContain('tester@parkio.dev');
    expect(document.title).toBe(locale === 'tr' ? 'Parkio — Hesap' : 'Parkio — Account');
    // The page alone: without the stylesheet the shell shows its wide and its narrow navigation at once.
    expect(await axe(screen.getByRole('main'))).toHaveNoViolations();
  });

  it('gives a password manager the account and the current password', async () => {
    const { container } = open();
    await submitButton();

    expect(passwordField()).toHaveAttribute('autocomplete', 'current-password');
    expect(container.querySelector('form input[autocomplete="username"]')).toHaveValue('tester@parkio.dev');
  });

  it('leads a signed-out visitor through sign-in and back', async () => {
    open('/delete-account', { signedIn: false });

    await waitFor(() => expect(path()).toBe('/login'));
    expect(runtime.router.state.location.search).toBe('?return=%2Fdelete-account');
    act(() => void signInAs(runtime, ['USER']));

    expect(await submitButton()).toBeInTheDocument();
    expect(path()).toBe('/delete-account');
  });

  it('goes to the profile without a word while the server does not offer deletion', async () => {
    const asked = vi.fn();
    const status = held(refusal(403, 'ACCOUNT_ERASURE_DISABLED'));
    server.use(
      http.get(`${API_BASE}/account/deletion-status`, () => {
        asked();
        return status.answer();
      }),
    );
    open();
    await waitFor(() => expect(asked).toHaveBeenCalled());
    // Nothing is promised before the answer either, nor in the tab's title.
    expect(document.body).not.toHaveTextContent(/delet/i);
    expect(document.title).toBe('Parkio — Account');
    await act(status.release);

    expect(await screen.findByRole('heading', { name: 'Profile page stub' })).toBeInTheDocument();
    expect(path()).toBe('/profile');
    expect(visited).not.toContain('/login');
    expect(asked).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(toast.showError).not.toHaveBeenCalled();
  });

  it('can ask again when it could not learn whether deletion is offered', async () => {
    failNextRead('/account/deletion-status');
    open();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Account' })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/delet/i);
    await pressRetry();

    expect(await submitButton()).toBeInTheDocument();
  });

  it('asks for no password when the deletion has already been requested', async () => {
    server.use(http.get(`${API_BASE}/account/deletion-status`, () => HttpResponse.json(running)));
    open();

    expect(await screen.findByText('Your account deletion is already in progress.')).toBeInTheDocument();
    expect(screen.queryByLabelText(en.passwordLabel)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.submit })).not.toBeInTheDocument();
  });

  it('goes back to the profile on cancel, and sends nothing', async () => {
    answerDeletion(accepted);
    open();
    await submitButton();
    await userEvent.setup().click(screen.getByRole('button', { name: en.cancel }));

    expect(await screen.findByRole('heading', { name: 'Profile page stub' })).toBeInTheDocument();
    expect(sentPasswords).toEqual([]);
  });

  it('asks for the password before it sends anything', async () => {
    answerDeletion(accepted);
    open();

    await askForDeletion('');

    expect(await screen.findByText('Password is required')).toBeInTheDocument();
    expect(passwordField()).toHaveFocus();
    expect(sentPasswords).toEqual([]);
  });

  // 401 INVALID_CREDENTIALS: an auth-service older than the 400.
  it.each([
    { from: 'the server', answer: wrongPassword },
    { from: 'an older server', answer: refusal(401, 'INVALID_CREDENTIALS') },
  ])('says a wrong password at the field and keeps the visitor signed in: $from', async ({ answer }) => {
    answerDeletion(answer);
    open();

    await askForDeletion();

    const said = await screen.findByText(en.wrongPassword);
    const field = passwordField();
    expect(said).toHaveAttribute('role', 'alert');
    expect(field).toHaveAttribute('aria-describedby', said.id);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(sentPasswords).toEqual([PASSWORD]);
    expect(runtime.authStore.getState().user?.email).toBe('tester@parkio.dev');
    expect(revokes).toBe(0);
    expect(path()).toBe('/delete-account');
    expect(toast.showError).not.toHaveBeenCalled();
  });

  it('says how long to wait after too many tries', async () => {
    answerDeletion(refusal(429, 'RATE_LIMITED', { 'Retry-After': '120' }));
    open();

    await askForDeletion();

    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts. Wait 2 minutes before trying again.');
    expect(screen.queryByText(en.unknown)).not.toBeInTheDocument();
    expect(runtime.authStore.getState().user).not.toBeNull();
  });

  it.each([
    { name: 'the request is accepted', answer: accepted },
    { name: 'the deletion had been requested before', answer: refusal(403, 'ACCOUNT_ERASURE_IN_PROGRESS') },
  ])('signs out like a sign-out and says that the deletion has started: $name', async ({ answer }) => {
    const toldOtherTabs = vi.spyOn(Storage.prototype, 'setItem');
    answerDeletion(answer);
    open();
    const accountId = runtime.authStore.getState().user?.id ?? '';
    keepShareDraft(accountId, { description: 'typed before' });
    expect(keptShareDraft(accountId)).not.toBeNull();
    await submitButton();
    runtime.queryClient.setQueryData(['me', 'profile'], { displayName: 'Test Driver' });

    await askForDeletion();

    expect(await screen.findByRole('heading', { level: 1, name: en.startedTitle })).toBeInTheDocument();
    expect(screen.getByText(en.startedBody)).toBeInTheDocument();
    expect(sentPasswords).toEqual([PASSWORD]);
    await waitFor(() => expect(revokes).toBe(1));
    const { user, accessToken } = runtime.authStore.getState();
    expect({ user, accessToken }).toEqual({ user: null, accessToken: null });
    expect(runtime.queryClient.getQueryData(['me', 'profile'])).toBeUndefined();
    expect(runtime.queryClient.getQueriesData({ queryKey: ['me'] })).toEqual([]);
    expect(keptShareDraft(accountId)).toBeNull();
    // The share form of the account's other tabs is emptied too.
    expect(toldOtherTabs).toHaveBeenCalledWith('parkio.signedOutEverywhere', `- ${accountId}`);
    await waitFor(() => expect(localStorage.getItem('parkio.signOutPending')).toBeNull());
    // Never by way of the sign-in page, and Back does not return to the form.
    expect(new Set(visited)).toEqual(new Set(['/delete-account', '/deletion-requested']));
    expect(runtime.router.state.historyAction).toBe('REPLACE');
    await userEvent.setup().click(screen.getByRole('link', { name: 'Explore without an account' }));
    expect(await screen.findByRole('heading', { name: 'Explore page stub' })).toBeInTheDocument();
  });

  // The answer would clear the refresh cookie of whoever has signed in on this browser by then.
  it('sends the request without the browser’s cookies', async () => {
    answerDeletion(accepted);
    open();

    await askForDeletion();
    await screen.findByRole('heading', { level: 1, name: en.startedTitle });

    // To an API on another origin this sends no cookie and stores none; on the app's own it does both.
    expect(sentCredentials).toEqual(['same-origin']);
  });

  it('sends one request however often the button is pressed', async () => {
    const first = held(accepted);
    answerDeletion(first.answer);
    open();
    const button = await submitButton();
    const user = await askForDeletion();
    await waitFor(() => expect(sentPasswords).toHaveLength(1));

    await user.click(button);
    await user.keyboard('{Enter}');
    await user.type(passwordField(), 'x{Enter}');
    await user.click(screen.getByRole('button', { name: en.cancel }));

    // Still on the page and still focusable: a disabled button would drop the keyboard to the page.
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Sending');
    expect(path()).toBe('/delete-account');
    await act(first.release);
    expect(sentPasswords).toEqual([PASSWORD]);
    expect(path()).toBe('/deletion-requested');
  });

  it.each([
    { name: 'no answer', answer: lost },
    { name: 'a server failure', answer: refusal(503, 'DURABLE_RECORDING_UNAVAILABLE') },
    { name: 'a failure of a server in between', answer: () => new HttpResponse('Bad gateway', { status: 502 }) },
    { name: 'another request for the account at that moment', answer: refusal(409, 'CONFLICT') },
  ])('claims nothing and can be tried again after $name', async ({ answer }) => {
    answerDeletion(answer, accepted);
    open();

    const user = await askForDeletion();

    expect(await screen.findByRole('alert')).toHaveTextContent(en.unknown);
    expect(runtime.authStore.getState().user).not.toBeNull();
    expect(path()).toBe('/delete-account');
    expect(passwordField()).toHaveValue(PASSWORD);
    await user.click(screen.getByRole('button', { name: en.submit }));

    expect(await screen.findByRole('heading', { level: 1, name: en.startedTitle })).toBeInTheDocument();
    expect(sentPasswords).toEqual([PASSWORD, PASSWORD]);
  });

  it('says what has probably happened when a second try finds the session ended', async () => {
    answerDeletion(lost, refusal(401, 'TOKEN_REVOKED'));
    open();
    const user = await askForDeletion();
    await screen.findByText(en.unknown);

    await user.click(screen.getByRole('button', { name: en.submit }));

    expect(await screen.findByRole('heading', { level: 1, name: en.sessionEndedTitle })).toBeInTheDocument();
    expect(screen.getByText(en.sessionEndedBody)).toBeInTheDocument();
    expect(screen.queryByText(en.startedTitle)).not.toBeInTheDocument();
    expect(runtime.authStore.getState().user).toBeNull();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  });

  it.each(['/delete-account', '/map', '/upload'])(
    'says so too when another request is the first to find the session ended, at %s',
    async (at) => {
      answerDeletion(lost);
      open();
      await askForDeletion();
      await screen.findByText(en.unknown);
      await act(async () => runtime.router.navigate(at));
      await waitFor(() => expect(path()).toBe(at));
      if (at === '/upload') await screen.findByRole('heading', { name: 'Share page stub' });
      keepShareDraft(accountId(), { note: 'typed' });
      const account = accountId();

      await findSessionEnded();

      expect(await screen.findByRole('heading', { level: 1, name: en.sessionEndedTitle })).toBeInTheDocument();
      expect(path()).toBe('/deletion-requested');
      expect(visited).not.toContain('/login');
      expect(sentPasswords).toHaveLength(1);
      expect(keptShareDraft(account)).toBeNull();
    },
  );

  it('does not name other reasons for the end of the session on the sign-in page', async () => {
    answerDeletion(lost);
    open();
    const user = await askForDeletion();
    await screen.findByText(en.unknown);
    await act(findSessionEnded);
    await screen.findByRole('heading', { level: 1, name: en.sessionEndedTitle });

    await user.click(screen.getByRole('link', { name: 'Sign in' }));

    expect(await screen.findByLabelText(/^Email/)).toBeInTheDocument();
    expect(path()).toBe('/login');
    expect(document.body).not.toHaveTextContent(/session (has )?ended/i);
  });

  it('remembers a request without an answer anew once the session has been renewed', async () => {
    answerDeletion(lost);
    open();
    const user = await askForDeletion();
    await screen.findByText(en.unknown);
    act(() => {
      const { setSession, user: signedIn } = runtime.authStore.getState();
      setSession('renewed-access-token', signedIn!);
    });
    await user.click(screen.getByRole('button', { name: en.submit }));
    await waitFor(() => expect(sentPasswords).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('button', { name: en.submit })).not.toHaveAttribute('aria-disabled', 'true'));

    await act(findSessionEnded);

    expect(await screen.findByRole('heading', { level: 1, name: en.sessionEndedTitle })).toBeInTheDocument();
  });

  it.each([
    {
      name: 'the visitor signs out',
      then: async () => {
        await runtime.authSession.logout();
      },
    },
    {
      name: 'the visitor signs out in another tab',
      then: async () => {
        const newValue = `sign-out ${accountId()}`;
        window.dispatchEvent(new StorageEvent('storage', { key: 'parkio.signOutPending', newValue }));
        await findSessionEnded();
      },
    },
    {
      // The deletion would have ended it: it had not started.
      name: 'the server has renewed the session since',
      then: async () => {
        const { setSession, user } = runtime.authStore.getState();
        setSession('renewed-access-token', user!);
        await findSessionEnded();
      },
    },
    {
      name: 'the server refuses to renew the session for another reason',
      then: async () => {
        server.use(http.post(`${API_BASE}/auth/refresh-token`, refusal(403, 'FORBIDDEN')));
        await findSessionEnded();
      },
    },
  ])('claims nothing after a request without an answer when $name', async ({ then }) => {
    answerDeletion(lost);
    open();
    await askForDeletion();
    await screen.findByText(en.unknown);

    await act(then);

    await waitFor(() => expect(path()).toBe('/login'));
    expect(visited).not.toContain('/deletion-requested');
  });

  it('claims nothing when the session ends after a request that the server refused', async () => {
    answerDeletion(wrongPassword);
    open();
    await askForDeletion();
    await screen.findByText(en.wrongPassword);

    await act(findSessionEnded);

    await waitFor(() => expect(path()).toBe('/login'));
    expect(visited).not.toContain('/deletion-requested');
  });

  // A finished deletion replaces the password, so the right one can be refused after a lost answer.
  it('does not say that the account is still there when an earlier request got no answer', async () => {
    answerDeletion(lost, wrongPassword);
    open();
    const user = await askForDeletion();
    await screen.findByText(en.unknown);

    await user.click(screen.getByRole('button', { name: en.submit }));

    await waitFor(() => expect(passwordField()).toHaveAccessibleDescription('Current password is incorrect.'));
    expect(screen.queryByText(en.wrongPassword)).not.toBeInTheDocument();
  });

  it('leads through sign-in and back when the session had ended before the first request', async () => {
    answerDeletion(refusal(401, 'TOKEN_REVOKED'));
    open();

    await askForDeletion();

    await waitFor(() => expect(path()).toBe('/login'));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
    expect(visited).not.toContain('/deletion-requested');
    expect(new URLSearchParams(runtime.router.state.location.search).get('return')).toBe('/delete-account');
    expect(toast.showError).not.toHaveBeenCalled();
  });

  it('starts afresh when another account takes the session over', async () => {
    open();
    await submitButton();
    await userEvent.type(passwordField(), PASSWORD);

    act(() => runtime.authStore.getState().setSession('other-access-token', nextUser));

    await waitFor(() => expect(screen.getByRole('main')).toHaveTextContent(nextUser.email));
    await submitButton();
    expect(passwordField()).toHaveValue('');
  });

  describe('answered late', () => {
    const answers = [
      { answered: 'accepted', answer: accepted },
      { answered: 'already running', answer: refusal(403, 'ACCOUNT_ERASURE_IN_PROGRESS') },
      { answered: 'wrong password', answer: wrongPassword },
      { answered: 'session ended', answer: refusal(401, 'TOKEN_REVOKED') },
      { answered: 'failed', answer: refusal(503, 'SERVICE_UNAVAILABLE') },
      { answered: 'lost', answer: lost as () => Response },
    ];

    it.each(answers.flatMap((row) => [{ ...row, at: '/delete-account' }, { ...row, at: '/map' }]))(
      'leaves the next account alone: $answered, at $at',
      async ({ answer, at }) => {
        const late = held(answer);
        answerDeletion(late.answer);
        open();
        await askForDeletion();
        await waitFor(() => expect(sentPasswords).toHaveLength(1));
        await act(async () => {
          await runtime.authSession.logout();
          await runtime.authSession.signIn(async () => ({ accessToken: 'other-access-token', user: nextUser }) as never);
          await runtime.router.navigate(at);
        });
        const toldOtherTabs = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
        const stored = vi.spyOn(Storage.prototype, 'setItem');
        expect(revokes).toBe(1);

        await act(late.release);

        expect.soft(runtime.authStore.getState().user?.id).toBe(nextUser.id);
        expect.soft(runtime.authStore.getState().accessToken).toBe('other-access-token');
        expect.soft(path()).toBe(at);
        expect.soft(revokes).toBe(1);
        expect.soft(toldOtherTabs).not.toHaveBeenCalled();
        expect.soft(stored).not.toHaveBeenCalled();
        expect.soft(toast.showError).not.toHaveBeenCalled();
        expect.soft(screen.queryByText(en.wrongPassword)).toBeNull();
        expect.soft(screen.queryByText(en.unknown)).toBeNull();
        if (at === '/delete-account') {
          // The form belongs to the next account now: usable, and without the first one's password.
          expect.soft(await submitButton()).not.toHaveAttribute('aria-disabled', 'true');
          expect.soft(passwordField()).toHaveValue('');
          expect.soft(screen.getByRole('main')).toHaveTextContent(nextUser.email);
        }
      },
    );

    const signOut = async () => {
      await runtime.authSession.logout();
    };

    it.each([
      { answered: 'accepted', answer: accepted, ended: 'signed out', end: signOut, heading: en.startedTitle },
      { answered: 'accepted', answer: accepted, ended: 'been signed out', end: findSessionEnded, heading: en.startedTitle },
      {
        answered: 'lost',
        answer: lost as () => Response,
        ended: 'been signed out',
        end: findSessionEnded,
        heading: en.sessionEndedTitle,
      },
    ])('still tells it when the visitor has $ended meanwhile: $answered', async ({ answer, end, heading }) => {
      const late = held(answer);
      answerDeletion(late.answer);
      open();
      await askForDeletion();
      await waitFor(() => expect(sentPasswords).toHaveLength(1));
      await act(end);
      expect(visited).not.toContain('/deletion-requested');

      await act(late.release);

      expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
      expect(toast.showError).not.toHaveBeenCalled();
    });

    it('tells who has filled in the share form that the deletion has started', async () => {
      const late = held(accepted);
      answerDeletion(late.answer);
      open();
      await askForDeletion();
      await waitFor(() => expect(sentPasswords).toHaveLength(1));
      await act(async () => runtime.router.navigate('/upload'));
      await screen.findByRole('heading', { name: 'Share page stub' });

      await act(late.release);

      expect(await screen.findByRole('heading', { level: 1, name: en.startedTitle })).toBeInTheDocument();
      expect(sessionStorage).toHaveLength(0);
    });

    it('leaves the same account alone when it has signed in again meanwhile and the answer is lost', async () => {
      const late = held(lost as () => Response);
      answerDeletion(late.answer);
      open();
      await askForDeletion();
      await waitFor(() => expect(sentPasswords).toHaveLength(1));
      const { user } = runtime.authStore.getState();
      await act(findSessionEnded);
      act(() => runtime.authStore.getState().setSession('new-access-token', user!));

      await act(late.release);

      expect(runtime.authStore.getState().accessToken).toBe('new-access-token');
      expect(visited).not.toContain('/deletion-requested');
      expect(toast.showError).toHaveBeenCalledExactlyOnceWith(en.unknown);
    });

    it('says that it is not known, and no more, when the visitor has signed out meanwhile and it is lost', async () => {
      const late = held(lost as () => Response);
      answerDeletion(late.answer);
      open();
      await askForDeletion();
      await waitFor(() => expect(sentPasswords).toHaveLength(1));
      await act(signOut);

      await act(late.release);

      expect(toast.showError).toHaveBeenCalledExactlyOnceWith(en.unknown);
      expect(visited).not.toContain('/deletion-requested');
    });

    it.each([
      { answered: 'wrong password', answer: wrongPassword, says: en.wrongPassword },
      { answered: 'failed', answer: refusal(503, 'SERVICE_UNAVAILABLE'), says: en.unknown },
    ])('tells a failure to who has left the page: $answered', async ({ answer, says }) => {
      const late = held(answer);
      answerDeletion(late.answer);
      open();
      await askForDeletion();
      await waitFor(() => expect(sentPasswords).toHaveLength(1));
      await act(async () => runtime.router.navigate('/map'));

      await act(late.release);

      expect(toast.showError).toHaveBeenCalledExactlyOnceWith(says);
      expect(path()).toBe('/map');
      expect(runtime.authStore.getState().user).not.toBeNull();
    });
  });
});

describe('the page after a deletion request', () => {
  it('has nothing to say to who opens its address', async () => {
    open('/deletion-requested', { signedIn: false });

    expect(await screen.findByRole('heading', { name: 'Explore page stub' })).toBeInTheDocument();
    expect(screen.queryByText(en.startedTitle)).not.toBeInTheDocument();
  });

  it('does not tell an account that has signed in since that its deletion has started', async () => {
    open({ pathname: '/deletion-requested', state: { deletion: 'started' } });

    expect(await screen.findByRole('heading', { name: 'Map page stub' })).toBeInTheDocument();
    expect(visited).not.toContain('/login');
  });

  it.each(['started', 'unknown'])('can be read with a screen reader, in Turkish: %s', async (deletion) => {
    await withLocale('tr');
    const tr = accountDeletionTexts('tr');
    const { container } = open({ pathname: '/deletion-requested', state: { deletion } }, { signedIn: false });

    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent(deletion === 'started' ? tr.startedTitle : tr.sessionEndedTitle);
    expect(within(screen.getByRole('main')).getAllByRole('link')).toHaveLength(1);
    expect(await axe(container)).toHaveNoViolations();
  });
});
