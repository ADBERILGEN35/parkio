import type { GamificationProgress, LeaderboardEntry, PublicProfile } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { API_BASE, server } from '@/test/server';
import {
  createTestAppRuntime,
  renderWithProviders as renderWithBaseProviders,
  signInAs,
  withLocale,
} from '@/test/utils';
import { LeaderboardPage } from './LeaderboardPage';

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
    expect(document.body).not.toHaveTextContent(/trusted/i);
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

  it('highlights the current user with a "Your standing" card', async () => {
    useLeaderboardHandlers();
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    expect(await screen.findByText('Your standing')).toBeInTheDocument();
    expect(screen.getByText('#2')).toBeInTheDocument();
  });

  it('shows an honest "not in Top N" message when the caller is absent', async () => {
    useLeaderboardHandlers({
      rows: entries.filter((entry) => entry.userId !== MY_USER_ID),
    });
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    expect(await screen.findByText(/You are not in the current Top N yet/)).toBeInTheDocument();
  });

  it('requests a larger limit when "Show more" is clicked', async () => {
    const requestedLimits: (string | null)[] = [];
    const extended = [
      ...entries,
      { rank: 5, userId: '55555555-0000-0000-0000-000000000005', totalPoints: 50, currentLevel: 1 },
    ];
    useLeaderboardHandlers({
      rowsByLimit: { '10': entries, '20': extended },
      onLeaderboardRequest: (limit) => requestedLimits.push(limit),
    });
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    // Initial load requests the first step (top 10).
    expect(await screen.findByText('Showing top 10')).toBeInTheDocument();
    expect(requestedLimits).toContain('10');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Show more' }));

    // Re-queries with the next step (top 20) and shows the additional row.
    expect(await screen.findByText('Showing top 20')).toBeInTheDocument();
    expect(requestedLimits).toContain('20');
    expect(screen.getByText('50 pts')).toBeInTheDocument();
  });

  it('shows the empty state when there are no ranked users', async () => {
    useLeaderboardHandlers({ rows: [] });
    renderWithProviders(<LeaderboardPage />, { initialEntries: ['/leaderboard'] });

    expect(await screen.findByText('No contributors yet')).toBeInTheDocument();
  });
});
