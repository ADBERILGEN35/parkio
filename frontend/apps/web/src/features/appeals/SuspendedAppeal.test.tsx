import type { CaseAboutMe, CreateAppealRequest } from '@parkio/types';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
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

describe('SuspendedAppeal', () => {
  it('asks for the password to see the decision and appeal', () => {
    renderSuspended();

    expect(
      screen.getByText('Enter your password to see the decision about your account and appeal it.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
  });

  it('opens an appeal session with the password and files the appeal with that session only', async () => {
    const user = userEvent.setup();
    const seen = useAppealHandlers();
    const { runtime } = renderSuspended();

    await openSession(user);
    const item = (await screen.findByText('Your account was suspended')).closest('li')!;
    expect(within(item).getByText(/^Appeal by .*2099/)).toBeInTheDocument();
    await user.click(within(item).getByRole('button', { name: 'Appeal this decision' }));
    await user.type(screen.getByLabelText(NOTE_LABEL), 'I did not spam');
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));

    expect(await screen.findByText('Appeal submitted —')).toBeInTheDocument();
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
    expect(screen.getByRole('button', { name: 'Show the decision' })).toBeEnabled();
    expect(runtime.authStore.getState().lifecycle).toBe('account-restricted');
  });

  it('says a wrong password as sign-in says it', async () => {
    const user = userEvent.setup();
    answerSessionWith(401, 'INVALID_CREDENTIALS');
    renderSuspended();

    await openSession(user);

    expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument();
    expect(screen.queryByText(UNAVAILABLE)).not.toBeInTheDocument();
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

    expect(await screen.findByText('Your account is active again. Sign in to continue.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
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
    // The address is kept; only the password is asked again.
    expect(screen.getByLabelText('Email')).toHaveValue(EMAIL);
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
