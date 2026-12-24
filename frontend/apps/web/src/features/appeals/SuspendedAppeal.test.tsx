import type { CaseAboutMe, CreateAppealRequest } from '@parkio/types';
import type { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { performLogout } from '@/auth/logout';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders } from '@/test/utils';
import { SuspendedAppeal } from './SuspendedAppeal';

const APPEAL_TOKEN = 'appeal-token-1';
const EMAIL = 'appeal@example.test';
const PASSWORD = 'Testtest-testtest-1A';
const SUSPENSION_CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000d6';
const NOTE_LABEL = 'Why should this decision be reconsidered? (optional)';
const UNAVAILABLE = 'The appeal cannot be opened right now. Please try again later.';

const suspension: CaseAboutMe = {
  id: SUSPENSION_CASE_ID,
  reason: 'SPAM_BEHAVIOR',
  resolutionAction: 'SUSPEND_USER',
  resolvedAt: '2026-06-13T11:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'USER',
  spotId: null,
  appealDeadline: '2099-01-15T12:00:00Z',
};

const sessionAnswer = {
  accessToken: APPEAL_TOKEN,
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  refreshTokenExpiresAt: null,
  user: { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', email: EMAIL, status: 'SUSPENDED', roles: [] },
};

interface SeenCall {
  readonly call: 'session' | 'cases' | 'appeal';
  readonly authorization: string | null;
  readonly body?: unknown;
}

function useAppealHandlers(cases: CaseAboutMe[] = [suspension]) {
  const seen: SeenCall[] = [];
  server.use(
    http.post(`${API_BASE}/auth/appeal-session`, async ({ request }) => {
      seen.push({ call: 'session', authorization: request.headers.get('authorization'), body: await request.json() });
      return HttpResponse.json(sessionAnswer);
    }),
    http.get(`${API_BASE}/moderation/cases/me`, ({ request }) => {
      seen.push({ call: 'cases', authorization: request.headers.get('authorization') });
      return HttpResponse.json(cases);
    }),
    http.post(`${API_BASE}/moderation/appeals`, async ({ request }) => {
      const body = (await request.json()) as CreateAppealRequest;
      seen.push({ call: 'appeal', authorization: request.headers.get('authorization'), body });
      return HttpResponse.json(
        {
          id: '0b8f6c3a-0000-4000-8000-0000000000a6',
          appealUserId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
          caseId: body.caseId,
          note: body.note ?? null,
          status: 'OPEN',
          resolverModeratorId: null,
          resolutionNote: null,
          createdAt: '2026-06-13T12:00:00Z',
          resolvedAt: null,
        },
        { status: 201 },
      );
    }),
  );
  return seen;
}

function answerSessionWith(status: number, code: string, headers?: Record<string, string>) {
  server.use(
    http.post(`${API_BASE}/auth/appeal-session`, () =>
      HttpResponse.json(apiErrorBody(code, 'Refused.'), { status, headers }),
    ),
  );
}

function renderSuspended() {
  const runtime = createTestAppRuntime(undefined, ['/'], { bootstrapPending: true });
  runtime.authStore.getState().markAccountRestricted('ACCOUNT_NOT_ACTIVE');
  const onSignIn = vi.fn();
  renderWithProviders(<SuspendedAppeal onSignIn={onSignIn} />, { runtime });
  return { runtime, onSignIn };
}

async function openSession(user: UserEvent, { email = EMAIL } = {}) {
  if (email) await user.type(screen.getByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Password'), PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Show the decision' }));
}

function storedValues(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index) ?? '') ?? '');
}

/** What the query client still holds: every mutation's and query's state, errors with their causes. */
function cachedState(queryClient: QueryClient): unknown[] {
  return [
    ...queryClient.getMutationCache().getAll().map((mutation) => mutation.state),
    ...queryClient.getQueryCache().getAll().map((query) => ({ key: query.queryKey, state: query.state })),
  ];
}

/** Whether `text` is anywhere in `value`, also in an error's cause and in non-enumerable properties. */
function holds(value: unknown, text: string, seen = new Set<unknown>(), depth = 0): boolean {
  if (typeof value === 'string') return value.includes(text);
  if (!value || typeof value !== 'object' || depth > 10 || seen.has(value)) return false;
  if (value === globalThis || value instanceof Node) return false;
  seen.add(value);
  const keys = new Set<string>(Object.getOwnPropertyNames(value));
  if (value instanceof Error) ['message', 'cause'].forEach((key) => keys.add(key));
  for (const key of keys) {
    let child: unknown;
    try {
      child = (value as Record<string, unknown>)[key];
    } catch {
      continue;
    }
    if (holds(child, text, seen, depth + 1)) return true;
  }
  return false;
}

const DECISIONS_HEADING = { name: 'Decisions about you' } as const;

describe('SuspendedAppeal', () => {
  it('asks for the password to see the decision and appeal', async () => {
    const user = userEvent.setup();
    renderSuspended();

    expect(
      screen.getByText('Enter your password to see the decision about your account and appeal it.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    // As on sign-in, the password can be shown while it is typed.
    await user.click(screen.getByRole('button', { name: 'Show (Password)' }));
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
  });

  it('keeps neither the password nor the appeal token in the query client once the session is open', async () => {
    const user = userEvent.setup();
    useAppealHandlers();
    const { runtime } = renderSuspended();

    await openSession(user);
    expect(await screen.findByText('Your account was suspended')).toBeInTheDocument();

    const held = cachedState(runtime.queryClient);
    expect(holds(held, PASSWORD)).toBe(false);
    expect(holds(held, APPEAL_TOKEN)).toBe(false);
  });

  it('keeps no password in the query client after a refused password', async () => {
    const user = userEvent.setup();
    answerSessionWith(401, 'INVALID_CREDENTIALS');
    const { runtime } = renderSuspended();

    await openSession(user);
    expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument();

    expect(holds(cachedState(runtime.queryClient), PASSWORD)).toBe(false);
  });

  it('keeps no appeal token in the query client after a failed appeal', async () => {
    const user = userEvent.setup();
    useAppealHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/appeals`, () =>
        HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Unavailable.'), { status: 503 }),
      ),
    );
    const { runtime } = renderSuspended();

    await openSession(user);
    await user.click(await screen.findByRole('button', { name: 'Appeal this decision' }));
    await user.type(screen.getByLabelText(NOTE_LABEL), 'I did not spam');
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    await waitFor(() =>
      expect(runtime.queryClient.getMutationCache().getAll().map((mutation) => mutation.state.status)).toContain(
        'error',
      ),
    );

    expect(holds(cachedState(runtime.queryClient), APPEAL_TOKEN)).toBe(false);
  });

  it('drops the appeal session when the tab signs out', async () => {
    const user = userEvent.setup();
    useAppealHandlers();
    server.use(http.post(`${API_BASE}/auth/logout`, () => new HttpResponse(null, { status: 204 })));
    const { runtime } = renderSuspended();

    await openSession(user);
    expect(await screen.findByText('Your account was suspended')).toBeInTheDocument();
    await act(async () => {
      await performLogout(runtime.authSession);
    });

    await waitFor(() => expect(screen.queryByText('Your account was suspended')).not.toBeInTheDocument());
    expect(screen.queryByRole('heading', DECISIONS_HEADING)).not.toBeInTheDocument();
  });

  it('drops the appeal session when the page is closed', async () => {
    const user = userEvent.setup();
    useAppealHandlers();
    renderSuspended();

    await openSession(user);
    expect(await screen.findByText('Your account was suspended')).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });

    expect(screen.queryByText('Your account was suspended')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show the decision' })).toBeInTheDocument();
  });

  it('opens an appeal session with the password and files the appeal with that session only', async () => {
    const user = userEvent.setup();
    const seen = useAppealHandlers();
    const { runtime } = renderSuspended();

    await openSession(user);
    const item = (await screen.findByText('Your account was suspended')).closest('li')!;
    // The password form is gone: the focus goes to what replaced it.
    expect(screen.getByRole('heading', DECISIONS_HEADING)).toHaveFocus();
    expect(within(item).getByText(/^Appeal by .*2099/)).toBeInTheDocument();
    await user.click(within(item).getByRole('button', { name: 'Appeal this decision' }));
    await user.type(screen.getByLabelText(NOTE_LABEL), 'I did not spam');
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));

    expect(await screen.findByText('Appeal submitted —')).toBeInTheDocument();
    expect(screen.getByText('Appeal submitted —').parentElement).toHaveFocus();
    // The list is read again, so it shows the appeal's state.
    await waitFor(() => expect(seen.map((entry) => entry.call)).toEqual(['session', 'cases', 'appeal', 'cases']));
    const appealAuthorization = `Bearer ${APPEAL_TOKEN}`;
    expect(seen).toEqual([
      { call: 'session', authorization: null, body: { email: EMAIL, password: PASSWORD } },
      { call: 'cases', authorization: appealAuthorization },
      { call: 'appeal', authorization: appealAuthorization, body: { caseId: SUSPENSION_CASE_ID, note: 'I did not spam' } },
      { call: 'cases', authorization: appealAuthorization },
    ]);
    // The appeal token is never the app's session, and it is kept nowhere.
    expect(runtime.authStore.getState()).toMatchObject({ lifecycle: 'account-restricted', accessToken: null });
    expect(storedValues(localStorage).join(' ')).not.toContain(APPEAL_TOKEN);
    expect(storedValues(sessionStorage).join(' ')).not.toContain(APPEAL_TOKEN);
  });

  it('reads "try again later" when an older gateway refuses the appeal session', async () => {
    const user = userEvent.setup();
    answerSessionWith(401, 'MISSING_TOKEN');
    const { runtime } = renderSuspended();

    await openSession(user);

    expect(await screen.findByText(UNAVAILABLE)).toBeInTheDocument();
    expect(screen.queryByText('Invalid email or password.')).not.toBeInTheDocument();
    // Not the user's to fix: the code and the trace id stay, for support.
    expect(screen.getByText(/MISSING_TOKEN/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show the decision' })).not.toHaveAttribute('aria-disabled');
    expect(runtime.authStore.getState().lifecycle).toBe('account-restricted');
  });

  it('says a wrong password as sign-in says it', async () => {
    const user = userEvent.setup();
    answerSessionWith(401, 'INVALID_CREDENTIALS');
    renderSuspended();

    await openSession(user);

    expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument();
    expect(screen.queryByText(UNAVAILABLE)).not.toBeInTheDocument();
    // The user's to fix, so no diagnostic ids, as on sign-in.
    expect(screen.queryByText(/INVALID_CREDENTIALS/)).not.toBeInTheDocument();
    expect(screen.queryByText(/trace-test/)).not.toBeInTheDocument();
  });

  it('asks to wait after too many attempts', async () => {
    const user = userEvent.setup();
    answerSessionWith(429, 'RATE_LIMITED', { 'Retry-After': '30' });
    renderSuspended();

    await openSession(user);

    expect(await screen.findByText(/Too many attempts/)).toBeInTheDocument();
  });

  it('sends an account that is active again to sign-in', async () => {
    const user = userEvent.setup();
    answerSessionWith(409, 'ACCOUNT_NOT_SUSPENDED');
    const { onSignIn } = renderSuspended();

    await openSession(user);

    // The shared error catalogue's text, as the phone app shows it.
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Your account is not suspended\. Sign in to continue\.$/);
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it('points an account that cannot appeal in the app to the contact address', async () => {
    const user = userEvent.setup();
    answerSessionWith(403, 'USER_NOT_ACTIVE');
    renderSuspended();

    await openSession(user);

    expect(
      await screen.findByText('This account cannot appeal in the app. Please write to the address below.'),
    ).toBeInTheDocument();
  });

  it('sends the user to sign-in when the account status changed during the session', async () => {
    const user = userEvent.setup();
    useAppealHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/me`, () =>
        HttpResponse.json(apiErrorBody('TOKEN_REVOKED', 'Revoked.'), { status: 401 }),
      ),
    );
    const { onSignIn } = renderSuspended();

    await openSession(user);

    expect(
      await screen.findByText('Your account status has changed. Sign in again to continue.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it('reads "try again later" when the gateway refuses the appeal token at once', async () => {
    const user = userEvent.setup();
    useAppealHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/me`, () =>
        HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'Invalid token.'), { status: 401 }),
      ),
    );
    renderSuspended();

    await openSession(user);

    expect(await screen.findByText(UNAVAILABLE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show the decision' })).toBeInTheDocument();
  });

  it('asks for the password again once the session has ended, and keeps the decision and the note', async () => {
    const user = userEvent.setup();
    const seen = useAppealHandlers();
    let appealCalls = 0;
    server.use(
      http.post(`${API_BASE}/moderation/appeals`, async ({ request }) => {
        appealCalls += 1;
        if (appealCalls === 1) {
          return HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'Expired.'), { status: 401 });
        }
        const body = (await request.json()) as CreateAppealRequest;
        seen.push({ call: 'appeal', authorization: request.headers.get('authorization'), body });
        return HttpResponse.json(
          {
            id: '0b8f6c3a-0000-4000-8000-0000000000a7',
            appealUserId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
            caseId: body.caseId,
            note: body.note ?? null,
            status: 'OPEN',
            resolverModeratorId: null,
            resolutionNote: null,
            createdAt: '2026-06-13T12:30:00Z',
            resolvedAt: null,
          },
          { status: 201 },
        );
      }),
    );
    renderSuspended();

    await openSession(user);
    await user.click(await screen.findByRole('button', { name: 'Appeal this decision' }));
    await user.type(screen.getByLabelText(NOTE_LABEL), 'I did not spam');
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));

    expect(
      await screen.findByText('Your appeal session has ended. Enter your password again to continue.'),
    ).toBeInTheDocument();
    // The address is kept; only the password is asked again, and the focus waits there.
    expect(screen.getByLabelText('Email')).toHaveValue(EMAIL);
    expect(screen.getByLabelText('Password')).toHaveFocus();
    await openSession(user, { email: '' });

    expect(await screen.findByLabelText(NOTE_LABEL)).toHaveValue('I did not spam');
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    expect(await screen.findByText('Appeal submitted —')).toBeInTheDocument();
    expect(seen.filter((entry) => entry.call === 'appeal')).toEqual([
      {
        call: 'appeal',
        authorization: `Bearer ${APPEAL_TOKEN}`,
        body: { caseId: SUSPENSION_CASE_ID, note: 'I did not spam' },
      },
    ]);
  });

  it('offers a retry when the decisions cannot be read', async () => {
    const user = userEvent.setup();
    useAppealHandlers();
    let casesCalls = 0;
    server.use(
      http.get(`${API_BASE}/moderation/cases/me`, () => {
        casesCalls += 1;
        return casesCalls === 1
          ? HttpResponse.json(apiErrorBody('USER_STATUS_UNAVAILABLE', 'Unavailable.'), { status: 503 })
          : HttpResponse.json([suspension]);
      }),
    );
    renderSuspended();

    await openSession(user);
    await user.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('Your account was suspended')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('says so when no decision can be shown', async () => {
    const user = userEvent.setup();
    useAppealHandlers([]);
    renderSuspended();

    await openSession(user);

    expect(
      await screen.findByText('No decision about your account can be shown here. Please write to the address below.'),
    ).toBeInTheDocument();
  });
});
