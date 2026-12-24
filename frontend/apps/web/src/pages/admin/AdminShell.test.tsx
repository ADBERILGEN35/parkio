import { act, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { moderationKeys } from '@/data/keys';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { answerWaitingWork } from '@/test/waitingWork';
import { AdminShell } from './AdminShell';

beforeEach(() => answerWaitingWork());

function renderAdminShell(path = '/admin') {
  return renderWithProviders(
    <Routes>
      <Route path="/admin" element={<AdminShell />}>
        <Route index element={<p>Dashboard page</p>} />
        <Route path="users/*" element={<p>Users page</p>} />
        <Route path="waitlist" element={<p>Waitlist page</p>} />
        <Route path="security" element={<p>Security page</p>} />
        <Route path="analytics" element={<p>Analytics page</p>} />
        <Route path="audit" element={<p>Audit page</p>} />
        <Route path="system" element={<p>System page</p>} />
      </Route>
      <Route path="/admin/moderation" element={<p>Moderation page</p>} />
    </Routes>,
    {
      authRoles: ['ADMIN'],
      initialEntries: [path],
    },
  );
}

describe('AdminShell manifest-derived navigation', () => {
  it('preserves every label, destination, and ordering from the former sidebar', () => {
    renderAdminShell();

    const navigation = screen.getByRole('navigation', { name: 'Admin' });
    expect(
      within(navigation)
        .getAllByRole('link')
        .map((link) => ({
          label: link.textContent,
          destination: link.getAttribute('href'),
        })),
    ).toEqual([
      { label: 'Dashboard', destination: '/admin' },
      { label: 'Users', destination: '/admin/users' },
      { label: 'Waitlist', destination: '/admin/waitlist' },
      { label: 'Security', destination: '/admin/security' },
      { label: 'Moderation', destination: '/admin/moderation' },
      { label: 'Analytics', destination: '/admin/analytics' },
      { label: 'Audit', destination: '/admin/audit' },
      { label: 'System', destination: '/admin/system' },
    ]);
  });

  it('preserves exact dashboard matching and nested users visibility', () => {
    renderAdminShell('/admin/users/6f9619ff-8b86-4d01-b42d-00cf4fc964ff');

    expect(screen.getByRole('link', { name: 'Dashboard' })).not.toHaveAttribute(
      'aria-current',
    );
    expect(screen.getByRole('link', { name: 'Users' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByText('Users page')).toBeInTheDocument();
  });
});

// PG-19: whoever is on another admin page sees that work waits.
describe('AdminShell number of waiting decisions', () => {
  const moderation = () => screen.getByRole('link', { name: /^Moderation/ });
  const failing = (path: string) => http.get(`${API_BASE}${path}`, () => HttpResponse.json({}, { status: 503 }));

  it('adds up everything that waits, beside the way to it', async () => {
    answerWaitingWork({ spots: 1, openCases: 2, casesInReview: 1, decidedCases: 7, openAppeals: 3, decidedAppeals: 2 });
    renderAdminShell('/admin/users');

    await waitFor(() => expect(moderation()).toHaveAccessibleName('Moderation 7 waiting for a decision'));
    expect(moderation()).toHaveAttribute('href', '/admin/moderation');
  });

  it('shows no number while nothing waits', async () => {
    let answered = 0;
    const answer = () => {
      answered += 1;
      return HttpResponse.json([]);
    };
    server.use(
      http.get(`${API_BASE}/parking/review-queue`, answer),
      http.get(`${API_BASE}/moderation/cases`, answer),
      http.get(`${API_BASE}/moderation/appeals`, answer),
    );
    const { queryClient } = renderAdminShell();
    // Nor before the answers are there.
    expect(moderation()).toHaveAccessibleName('Moderation');

    await waitFor(() => expect(answered).toBe(3));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(moderation()).toHaveAccessibleName('Moderation');
  });

  it('says that there may be more when a list was cut or could not be read', async () => {
    answerWaitingWork({ openCases: 80, openAppeals: 2 });
    const { unmount } = renderAdminShell();
    await waitFor(() => expect(moderation()).toHaveAccessibleName('Moderation 52+ waiting for a decision'));
    unmount();

    answerWaitingWork({ openCases: 3 });
    server.use(failing('/moderation/appeals'));
    renderAdminShell();
    await waitFor(() => expect(moderation()).toHaveAccessibleName('Moderation 3+ waiting for a decision'));
  });

  it('keeps the number while a list that never loaded is read again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    answerWaitingWork({ openCases: 3 });
    let asked = 0;
    server.use(
      http.get(`${API_BASE}/moderation/appeals`, async () => {
        asked += 1;
        if (asked > 1) await delay('infinite');
        return HttpResponse.json({}, { status: 503 });
      }),
    );
    renderAdminShell();
    await waitFor(() => expect(moderation()).toHaveAccessibleName('Moderation 3+ waiting for a decision'));

    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    await waitFor(() => expect(asked).toBe(2));

    expect(moderation()).toHaveAccessibleName('Moderation 3+ waiting for a decision');
  });

  it('does not pass off lists that could not be read as no work', async () => {
    server.use(failing('/parking/review-queue'), failing('/moderation/cases'), failing('/moderation/appeals'));
    renderAdminShell();

    await waitFor(() =>
      expect(moderation()).toHaveAccessibleName('Moderation ? The number of waiting decisions could not be read'),
    );
  });

  it('does not pass off a failed refresh as no work when nothing waited before', async () => {
    answerWaitingWork({ openCases: 1 });
    const { queryClient } = renderAdminShell();
    const refresh = () => queryClient.invalidateQueries({ queryKey: moderationKeys.all });
    await waitFor(() => expect(moderation()).toHaveAccessibleName('Moderation 1 waiting for a decision'));
    answerWaitingWork();
    await refresh();
    await waitFor(() => expect(moderation()).toHaveAccessibleName('Moderation'));

    // One list is enough, while the others go on to answer that nothing waits.
    server.use(failing('/moderation/cases'));
    await refresh();
    await waitFor(() =>
      expect(moderation()).toHaveAccessibleName('Moderation ? The number of waiting decisions could not be read'),
    );

    answerWaitingWork();
    await refresh();
    await waitFor(() => expect(moderation()).toHaveAccessibleName('Moderation'));
  });

  it('counts again after a decision', async () => {
    answerWaitingWork({ spots: 1, openCases: 1, openAppeals: 1 });
    const { queryClient } = renderAdminShell();
    await waitFor(() => expect(moderation()).toHaveAccessibleName('Moderation 3 waiting for a decision'));

    // What the moderation page refreshes when an appeal was answered, a case resolved, a decision on a spot refused.
    // A decided spot leaves the number with the next read: parking-service applies a decision a moment later.
    for (const [left, refreshed] of [
      [{ spots: 1, openCases: 1 }, moderationKeys.appealsRoot()],
      [{ spots: 1 }, moderationKeys.casesRoot()],
      [{}, moderationKeys.spotReviewQueue()],
    ] as const) {
      answerWaitingWork(left);
      await queryClient.invalidateQueries({ queryKey: refreshed });
      const waiting = Object.keys(left).length;
      await waitFor(() =>
        expect(moderation()).toHaveAccessibleName(waiting ? `Moderation ${waiting} waiting for a decision` : 'Moderation'),
      );
    }
  });

  it('counts again by itself every minute, and less often after a failure', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const minutes = (count: number) => act(() => vi.advanceTimersByTimeAsync(count * 60_000));
    let asked = 0;
    let failing = false;
    server.use(
      http.get(`${API_BASE}/parking/review-queue`, () => {
        asked += 1;
        return failing
          ? HttpResponse.json({}, { status: 503 })
          : HttpResponse.json(Array.from({ length: asked }, (_, index) => ({ id: `spot-${index}` })));
      }),
    );
    renderAdminShell();
    await waitFor(() => expect(moderation()).toHaveAccessibleName('Moderation 1 waiting for a decision'));

    await minutes(1);
    await waitFor(() => expect(moderation()).toHaveAccessibleName('Moderation 2 waiting for a decision'));

    failing = true;
    await minutes(1);
    await waitFor(() => expect(asked).toBe(3));
    // The last number stands: a failure says nothing about the work.
    expect(moderation()).toHaveAccessibleName('Moderation 2 waiting for a decision');
    await minutes(4);
    expect(asked).toBe(3);
    await minutes(1);
    await waitFor(() => expect(asked).toBe(4));
  });

  it('says it in Turkish', async () => {
    await withLocale('tr');
    answerWaitingWork({ openAppeals: 1 });
    renderAdminShell();

    await waitFor(() =>
      expect(screen.getByRole('link', { name: /^Moderasyon/ })).toHaveAccessibleName('Moderasyon 1 karar bekliyor'),
    );
  });
});
