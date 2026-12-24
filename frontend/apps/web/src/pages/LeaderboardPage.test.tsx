import type { GamificationProgress, LeaderboardEntry, PublicProfile } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import {
  createTestAppRuntime,
  renderWithProviders as renderWithBaseProviders,
  signInAs,
  withLocale,
} from '@/test/utils';
import { gamificationKeys } from '@/data/keys';
import { LeaderboardPage } from './LeaderboardPage';
import { failNextRead, pressRetry } from '@/test/failedRead';

let runtime: WebAppRuntime;

function renderWithProviders(
  ui: Parameters<typeof renderWithBaseProviders>[0],
  options: Parameters<typeof renderWithBaseProviders>[1] = {},
) {
  return renderWithBaseProviders(ui, { ...options, runtime });
}

const MY_USER_ID = 'aaaaaaaa-0000-0000-0000-000000000002';

const entries: LeaderboardEntry[] = [
  { rank: 1, userId: '11111111-0000-0000-0000-000000000001', totalPoints: 500, currentLevel: 5 },
  { rank: 2, userId: MY_USER_ID, totalPoints: 300, currentLevel: 3 },
  { rank: 3, userId: '33333333-0000-0000-0000-000000000003', totalPoints: 200, currentLevel: 2 },
  { rank: 4, userId: '44444444-0000-0000-0000-000000000004', totalPoints: 100, currentLevel: 1 },
];

const progress: GamificationProgress = {
  userId: MY_USER_ID,
  totalPoints: 300,
  currentLevel: 3,
  updatedAt: '2026-06-11T09:00:00Z',
};

/**
 * Real display names the users service holds for these ids. The leaderboard is anonymous
 * (owner decision, 2026-11-30): none of them may appear, and no profile is requested.
 */
const profileNames: Record<string, string> = {
  '11111111-0000-0000-0000-000000000001': 'Ada Lovelace',
  [MY_USER_ID]: 'Test Driver',
  '33333333-0000-0000-0000-000000000003': 'Grace Hopper',
};

function publicProfile(userId: string, displayName: string): PublicProfile {
  return {
    userId,
    displayName,
    city: 'İzmir',
    trustBand: 'HIGH_TRUST',
    currentLevel: 3,
    memberSince: '2026-01-01T00:00:00Z',
  };
}

interface HandlerOptions {
  rows?: LeaderboardEntry[];
  /** Override the leaderboard rows returned for a specific requested limit. */
  rowsByLimit?: Record<string, LeaderboardEntry[]>;
  myProgress?: GamificationProgress | null;
  onLeaderboardRequest?: (limit: string | null) => void;
  onProfileRequest?: (userId: string) => void;
}

function useLeaderboardHandlers(options: HandlerOptions = {}) {
  const {
    rows = entries,
    rowsByLimit,
    myProgress = progress,
    onLeaderboardRequest,
    onProfileRequest,
  } = options;

  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/gamification/me/progress`, () =>
      myProgress ? HttpResponse.json(myProgress) : new HttpResponse(null, { status: 404 }),
    ),
    http.get(`${API_BASE}/gamification/leaderboard`, ({ request }) => {
      const limit = new URL(request.url).searchParams.get('limit');
      onLeaderboardRequest?.(limit);
      const resolved = (limit && rowsByLimit?.[limit]) || rows;
      return HttpResponse.json(resolved);
    }),
    // Answers like the real endpoint, so a page that still enriched rows would show the names.
    http.get(`${API_BASE}/users/:userId/public-profile`, ({ params }) => {
      const userId = String(params.userId);
      onProfileRequest?.(userId);
      const name = profileNames[userId];
      if (!name) return new HttpResponse(null, { status: 404 });
      return HttpResponse.json(publicProfile(userId, name));
    }),
  );
}

/** `count` ranked rows with distinct ids ("Driver 1000", "Driver 1001", ...). */
function rankedRows(count: number): LeaderboardEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    rank: index + 1,
    userId: `${String(1000 + index)}aaaa-0000-0000-0000-000000000000`,
    totalPoints: 1000 - index * 10,
    currentLevel: 1,
  }));
}

describe('LeaderboardPage', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
  });

  it('renders the top-3 podium', async () => {
    useLeaderboardHandlers();
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    const podium = await screen.findByRole('region', { name: 'Top contributors' });
    // All three podium contributors are present under their anonymous labels.
    expect(within(podium).getByText('Driver 1111')).toBeInTheDocument();
    expect(within(podium).getByText('Driver 3333')).toBeInTheDocument();
    expect(within(podium).getByText('500')).toBeInTheDocument();
  });

  it('shows other users only by their anonymous label and requests no profiles', async () => {
    const profileRequests: string[] = [];
    useLeaderboardHandlers({ onProfileRequest: (userId) => profileRequests.push(userId) });
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    // Same label as mobile: the first four hex digits of the user id, upper-cased.
    expect(await screen.findByText('Driver 1111')).toBeInTheDocument();
    expect(screen.getByText('Driver 3333')).toBeInTheDocument();
    expect(screen.getByText('Driver 4444')).toBeInTheDocument();
    // The caller sees their own anonymous label, marked as theirs.
    expect(screen.getByText('Driver AAAA')).toBeInTheDocument();
    expect(await screen.findByText('Your standing')).toBeInTheDocument();
    // Give a profile request time to land before asserting that none was made.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(profileRequests).toEqual([]);
    for (const name of Object.values(profileNames)) {
      expect(document.body).not.toHaveTextContent(name);
    }
    // The trust band came from the profile, so it no longer shows either.
    expect(document.body).not.toHaveTextContent(/high trust/i);
  });

  it("shows the server's handle, which is the same for every viewer, also on the caller's own row", async () => {
    const own = progress.userId;
    useLeaderboardHandlers({
      rows: entries.map((entry, index) => ({
        ...entry,
        handle: `9BC1F${index}`,
        isMe: entry.userId === own,
      })),
    });
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    for (const index of entries.keys()) {
      expect(await screen.findByText(`Driver 9BC1F${index}`)).toBeInTheDocument();
    }
    expect(screen.queryByText(`Driver ${own.slice(0, 4).toUpperCase()}`)).not.toBeInTheDocument();
  });

  it('renders the row text in Turkish', async () => {
    await withLocale('tr');
    // Caller ranked 5th, so their own row is in the table (ranks 4+) rather than on the podium.
    const rows: LeaderboardEntry[] = [
      { rank: 1, userId: '11111111-0000-0000-0000-000000000001', totalPoints: 500, currentLevel: 5 },
      { rank: 2, userId: '33333333-0000-0000-0000-000000000003', totalPoints: 200, currentLevel: 2 },
      { rank: 3, userId: '44444444-0000-0000-0000-000000000004', totalPoints: 150, currentLevel: 2 },
      { rank: 4, userId: '55555555-0000-0000-0000-000000000005', totalPoints: 100, currentLevel: 1 },
      { rank: 5, userId: MY_USER_ID, totalPoints: 50, currentLevel: 1 },
    ];
    useLeaderboardHandlers({ rows, myProgress: { ...progress, totalPoints: 50, currentLevel: 1 } });
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    const table = await screen.findByRole('list');
    const [otherRow, myRow] = within(table).getAllByRole('listitem');
    expect(otherRow).toHaveTextContent('Sürücü 5555');
    expect(otherRow).toHaveTextContent('Seviye 1');
    expect(otherRow).toHaveTextContent('100 puan');
    expect(myRow).toHaveTextContent('Sürücü AAAA');
    expect(myRow).toHaveTextContent('(siz)');
    expect(myRow).toHaveTextContent('50 puan');
    expect(table).not.toHaveTextContent(/\(you\)|Level|pts/);
  });

  it('groups the digits of long numbers', async () => {
    const rows = [...entries.map((entry) => ({ ...entry, totalPoints: 90_000 - entry.rank })), { ...entries[3]!, rank: 5, userId: '55555555-0000-0000-0000-000000000005', totalPoints: 12_340 }];
    useLeaderboardHandlers({ rows });
    const { container } = renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    const podium = await screen.findByRole('region', { name: 'Top contributors' });
    expect(within(podium).getByText('89,999')).toBeInTheDocument();
    expect(await screen.findByText('Your standing')).toBeInTheDocument();
    // The podium and the card above it.
    expect(screen.getAllByText('89,998')).toHaveLength(2);
    expect(screen.getByText('12,340 pts')).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/8999\d|12340/);
  });

  it('highlights the current user with a "Your standing" card', async () => {
    useLeaderboardHandlers();
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    expect(await screen.findByText('Your standing')).toBeInTheDocument();
    expect(screen.getByText('#2')).toBeInTheDocument();
  });

  it('says how many ranks are shown when the caller is not among them', async () => {
    useLeaderboardHandlers({
      rows: entries.filter((entry) => entry.userId !== MY_USER_ID),
    });
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    expect(await screen.findByText(/You are not in the current top 3 yet/)).toBeInTheDocument();
  });

  it("marks the caller's row when the server sends a pseudonymous id with isMe", async () => {
    const pseudonymous = entries.map((entry) =>
      entry.userId === MY_USER_ID
        ? { ...entry, userId: 'bbbbbbbb-0000-0000-0000-000000000009', isMe: true }
        : { ...entry, isMe: false },
    );
    useLeaderboardHandlers({ rows: pseudonymous });
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    expect(await screen.findByText('Your standing')).toBeInTheDocument();
    expect(screen.getByText('#2')).toBeInTheDocument();
    const podium = screen.getByRole('region', { name: 'Top contributors' });
    expect(within(podium).getByText('Driver BBBB')).toHaveTextContent('(you)');
  });

  it('wraps long driver names instead of cutting the part that tells rows apart (E2E-WE-36)', async () => {
    useLeaderboardHandlers({ rows: rankedRows(6) });
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    const name = await screen.findByText('Driver 1005');
    expect(name).not.toHaveClass('truncate');
    expect(name).toHaveClass('break-words');
    expect(screen.getByText('Driver 1000')).not.toHaveClass('line-clamp-1');
  });

  it('keeps the loaded rows while "Show more" loads the next ranks', async () => {
    const requestedLimits: (string | null)[] = [];
    const topTen = rankedRows(10);
    const extended = [...topTen, ...rankedRows(12).slice(10)];
    let releaseNext: () => void = () => undefined;
    const nextAnswered = new Promise<void>((resolve) => {
      releaseNext = resolve;
    });
    useLeaderboardHandlers({ rowsByLimit: { '10': topTen, '20': extended } });
    server.use(
      http.get(`${API_BASE}/gamification/leaderboard`, async ({ request }) => {
        const limit = new URL(request.url).searchParams.get('limit');
        requestedLimits.push(limit);
        if (limit === '20') await nextAnswered;
        return HttpResponse.json(limit === '20' ? extended : topTen);
      }),
    );
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    expect(await screen.findByText('Showing top 10')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Show more' }));

    // Busy, not `disabled`: the pressed button keeps the keyboard, and a second press asks for nothing more.
    const loading = await screen.findByRole('button', { name: 'Loading leaderboard…' });
    expect(loading).toHaveAttribute('aria-busy', 'true');
    expect(loading).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Driver 1000')).toBeInTheDocument();
    releaseNext();

    const shown = await screen.findByText('Showing top 12');
    await waitFor(() => expect(shown).toHaveFocus());
    expect(requestedLimits).toEqual(['10', '20']);
    // Twelve of twenty asked for: every ranked driver is listed, nothing more to show.
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('keeps the loaded rows and shows the error when "Show more" fails', async () => {
    const topTen = rankedRows(10);
    useLeaderboardHandlers();
    server.use(
      http.get(`${API_BASE}/gamification/leaderboard`, ({ request }) => {
        const limit = new URL(request.url).searchParams.get('limit');
        return limit === '20'
          ? HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'boom'), { status: 500 })
          : HttpResponse.json(topTen);
      }),
    );
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    expect(await screen.findByText('Showing top 10')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Show more' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Driver 1000')).toBeInTheDocument();
    expect(screen.getByText('Showing top 10')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show more' })).not.toHaveAttribute('aria-disabled');
  });

  it('keeps the shown rows when "Show more" fails after the shorter list left the cache', async () => {
    const topTen = rankedRows(10);
    useLeaderboardHandlers();
    server.use(
      http.get(`${API_BASE}/gamification/leaderboard`, ({ request }) => {
        const limit = new URL(request.url).searchParams.get('limit');
        if (limit !== '20') return HttpResponse.json(topTen);
        // The shorter list is garbage-collected while the longer one loads.
        runtime.queryClient.removeQueries({ queryKey: gamificationKeys.leaderboard(10), exact: true });
        return HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'boom'), { status: 500 });
      }),
    );
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    expect(await screen.findByText('Showing top 10')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Show more' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Driver 1000')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show more' })).not.toHaveAttribute('aria-disabled');
  });

  it('shows the empty state when there are no ranked users', async () => {
    useLeaderboardHandlers({ rows: [] });
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    expect(await screen.findByText('No contributors yet')).toBeInTheDocument();
  });
});

describe('LeaderboardPage after a failed read (E2E-WE-41)', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
  });

  it('offers a retry that refetches the ranking', async () => {
    useLeaderboardHandlers();
    failNextRead('/gamification/leaderboard');
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    await pressRetry();
    expect(await screen.findByRole('region', { name: 'Top contributors' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
