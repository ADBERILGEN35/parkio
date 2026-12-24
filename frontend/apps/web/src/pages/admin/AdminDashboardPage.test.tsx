import type { AdminDashboard } from '@parkio/types';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { moderationKeys } from '@/data/keys';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { answerWaitingWork } from '@/test/waitingWork';
import { AdminDashboardPage } from './AdminDashboardPage';

// The live test's numbers (#809): nine accounts, six of them erased, none waiting for verification.
const dashboard: AdminDashboard = {
  totalUsers: 9,
  usersByStatus: { ACTIVE: 3, ERASED: 6 },
  verifiedUsers: 3,
  unverifiedUsers: 0,
  registrationsToday: 0,
  registrationsLast7Days: 2,
  registrationsLast30Days: 9,
  verificationConversionRate: 1 / 3,
  activeSessionCount: 2,
};

function useDashboardHandlers() {
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/admin/dashboard`, () => HttpResponse.json(dashboard)),
    http.get(`${API_BASE}/analytics/overview`, () => HttpResponse.json({}, { status: 503 })),
  );
  answerWaitingWork();
}

function renderPage() {
  return renderWithProviders(<AdminDashboardPage />, {
    authRoles: ['ADMIN'],
    initialEntries: ['/admin'],
  });
}

describe('AdminDashboardPage numbers', () => {
  function useLargeNumbers() {
    answerWaitingWork();
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/admin/dashboard`, () =>
        HttpResponse.json({ ...dashboard, totalUsers: 12345, verificationConversionRate: 0.456 }),
      ),
      http.get(`${API_BASE}/analytics/overview`, () =>
        HttpResponse.json({
          totalParkingCreated: 23456,
          totalParkingVerified: 0,
          totalParkingClaimed: 0,
          totalParkingRejected: 0,
          totalPointsEarned: 1000000,
          totalLevelUps: 0,
          totalNotificationsCreated: 0,
        }),
      ),
    );
  }

  it('groups the numbers in the app language', async () => {
    useLargeNumbers();
    renderPage();

    expect(await screen.findByText('12,345')).toBeInTheDocument();
    expect(screen.getByText('46%')).toBeInTheDocument();
    expect(await screen.findByText('23,456')).toBeInTheDocument();
    expect(screen.getByText('1,000,000')).toBeInTheDocument();
  });

  it('groups them in Turkish', async () => {
    await withLocale('tr');
    useLargeNumbers();
    renderPage();

    expect(await screen.findByText('12.345')).toBeInTheDocument();
    expect(screen.getByText('%46')).toBeInTheDocument();
    expect(await screen.findByText('1.000.000')).toBeInTheDocument();
  });
});

// #809: the verification counts leave out erased accounts, so the page says so; otherwise verified
// plus unverified, short of the total, reads as an error. It also says what the rate is a share of.
describe('AdminDashboardPage verification counts', () => {
  it('says that the verification counts leave out deleted accounts', async () => {
    useDashboardHandlers();
    renderPage();

    expect(await screen.findByText('Unverified')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Verified and unverified counts leave out deleted accounts and accounts being deleted. The verification rate is the verified share of the two counts together.',
      ),
    ).toBeInTheDocument();
  });

  it('says it in Turkish', async () => {
    await withLocale('tr');
    useDashboardHandlers();
    renderPage();

    expect(await screen.findByText('Doğrulanmamış')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Doğrulanmış ve doğrulanmamış sayılarına silinen ve silinmekte olan hesaplar dahil değildir. Doğrulama oranı, doğrulanmış hesapların bu iki sayının toplamına oranıdır.',
      ),
    ).toBeInTheDocument();
  });
});

// On a phone two cards share a row: a label longer than its card wraps inside it, even within a
// word, instead of running past the edge, where "Doğrulanmamış" read as "Doğrulanmamı".
describe('AdminDashboardPage card labels', () => {
  it('wraps a long label inside its card instead of cutting it', async () => {
    await withLocale('tr');
    useDashboardHandlers();
    renderPage();

    const label = await screen.findByText('Doğrulanmamış');
    expect(label).toHaveClass('break-words');
    expect(label).not.toHaveClass('truncate');
    expect(screen.getByText('Son 24 saatte kayıt olan')).toHaveClass('break-words');
  });
});

// PG-19: a spot has 30 minutes for a person's decision, and an appeal is a suspended driver's only way back.
describe('AdminDashboardPage work that waits for a decision', () => {
  const PLUS_NOTE = '“+” means that more may be waiting than was counted here.';

  /** The number of one kind of work, with the link that leads to it. */
  const tile = (name: string) => screen.findByRole('link', { name: new RegExp(`^${name}`) });

  it('shows one open appeal, and leads to the appeals', async () => {
    useDashboardHandlers();
    answerWaitingWork({ openAppeals: 1, decidedAppeals: 3 });
    renderPage();

    const appeals = await tile('Appeals');
    await waitFor(() => expect(appeals).toHaveAccessibleName('Appeals 1'));
    expect(appeals).toHaveAttribute('href', '/admin/moderation#appeals');
    expect(await tile('Spots waiting for review')).toHaveAccessibleName('Spots waiting for review 0');
    expect(await tile('Cases')).toHaveAccessibleName('Cases 0');
  });

  it('counts the cases that have no decision yet, taken by somebody or not', async () => {
    useDashboardHandlers();
    answerWaitingWork({ spots: 4, openCases: 2, casesInReview: 1, decidedCases: 5 });
    renderPage();

    const cases = await tile('Cases');
    await waitFor(() => expect(cases).toHaveAccessibleName('Cases 3'));
    expect(cases).toHaveAttribute('href', '/admin/moderation#cases');
    const spots = await tile('Spots waiting for review');
    expect(spots).toHaveAccessibleName('Spots waiting for review 4');
    expect(spots).toHaveAttribute('href', '/admin/moderation#spot-reviews');
    expect(screen.queryByText(PLUS_NOTE)).not.toBeInTheDocument();
  });

  it('says that a full list may go on, and not that its length is the number', async () => {
    useDashboardHandlers();
    answerWaitingWork({ spots: 130, openCases: 60, openAppeals: 49 });
    renderPage();

    await waitFor(async () => expect(await tile('Cases')).toHaveAccessibleName('Cases 50+'));
    expect(await tile('Spots waiting for review')).toHaveAccessibleName('Spots waiting for review 100+');
    expect(await tile('Appeals')).toHaveAccessibleName('Appeals 49');
    expect(screen.getByText(PLUS_NOTE)).toBeInTheDocument();
  });

  it('does not show a list that could not be read as no work, and asks again', async () => {
    useDashboardHandlers();
    answerWaitingWork({ openAppeals: 2 });
    let failing = true;
    server.use(
      http.get(`${API_BASE}/parking/review-queue`, () =>
        failing ? HttpResponse.json({}, { status: 503 }) : HttpResponse.json([{ id: 'spot-1' }]),
      ),
    );
    renderPage();

    const spots = await tile('Spots waiting for review');
    await waitFor(() => expect(spots).toHaveAccessibleName('Spots waiting for review Could not be read'));
    expect(await tile('Appeals')).toHaveAccessibleName('Appeals 2');
    const card = screen.getByRole('heading', { name: 'Waiting for a decision' }).parentElement!;
    expect(within(card).getByRole('alert')).toHaveTextContent('Some of these numbers could not be read.');

    failing = false;
    await userEvent.setup().click(within(card).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(spots).toHaveAccessibleName('Spots waiting for review 1'));
    expect(within(card).queryByRole('alert')).not.toBeInTheDocument();
  });

  describe('with a list that never loaded', () => {
    let asked: number;
    /** Lets the read that waits fail as well. */
    let answer: () => void;

    // Every read of the spots fails with a number of its own; from the second on it waits for `answer`.
    beforeEach(() => {
      asked = 0;
      useDashboardHandlers();
      server.use(
        http.get(`${API_BASE}/parking/review-queue`, async () => {
          asked += 1;
          const failure = apiErrorBody('INTERNAL_ERROR', 'Server text', `trace-${asked}`);
          if (asked > 1) await new Promise<void>((resolve) => (answer = resolve));
          return HttpResponse.json(failure, { status: 500 });
        }),
      );
    });

    async function openAndFail() {
      const { queryClient } = renderPage();
      const card = (await screen.findByRole('heading', { name: 'Waiting for a decision' })).parentElement!;
      const alert = await within(card).findByRole('alert');
      expect(alert).toHaveTextContent('trace-1');
      return { queryClient, card: within(card), alert };
    }

    it('goes on saying so while the list is read again by itself, without saying it twice', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      onTestFinished(() => void vi.useRealTimers());
      const { queryClient, card, alert } = await openAndFail();
      const unchanged = async () => {
        expect(await tile('Spots waiting for review')).toHaveAccessibleName('Spots waiting for review Could not be read');
        // The same element: another one, or other words in it, would be read out.
        expect(card.getByRole('alert')).toBe(alert);
        expect(alert).toHaveTextContent('trace-1');
        expect(card.getByRole('status')).toBeEmptyDOMElement();
      };

      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
      await waitFor(() => expect(asked).toBe(2));
      await unchanged();

      answer();
      await waitFor(() => expect(queryClient.isFetching({ queryKey: moderationKeys.all })).toBe(0));
      await unchanged();
    });

    it('says it again, with the number of the newest failure, after a press that did not help', async () => {
      const { card, alert } = await openAndFail();

      await userEvent.setup().click(card.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(asked).toBe(2));
      expect(card.getByRole('status')).toHaveTextContent('Trying again…');
      expect(card.getByRole('button', { name: 'Try again' })).toHaveFocus();

      answer();
      await waitFor(() => expect(card.getByRole('alert')).not.toBe(alert));
      expect(card.getByRole('alert')).toHaveTextContent('trace-2');
      expect(card.getByRole('button', { name: 'Try again' })).toHaveFocus();
    });
  });

  it('says it in Turkish', async () => {
    await withLocale('tr');
    useDashboardHandlers();
    answerWaitingWork({ spots: 1, openCases: 50, openAppeals: 2 });
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Karar bekleyenler' })).toBeInTheDocument();
    await waitFor(async () =>
      expect(await tile('İnceleme bekleyen yerler')).toHaveAccessibleName('İnceleme bekleyen yerler 1'),
    );
    expect(await tile('Vakalar')).toHaveAccessibleName('Vakalar 50+');
    expect(await tile('İtirazlar')).toHaveAccessibleName('İtirazlar 2');
    expect(screen.getByText('“+”: burada sayılandan fazlası bekliyor olabilir.')).toBeInTheDocument();
  });
});
