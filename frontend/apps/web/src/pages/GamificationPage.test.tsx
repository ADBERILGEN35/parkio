import type {
  GamificationAccessPolicy,
  LevelRule,
  LevelStanding,
  ParkioLocale,
  PointsSummary,
} from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import {
  createTestAppRuntime,
  renderWithProviders as renderWithBaseProviders,
  signInAs,
  withLocale,
} from '@/test/utils';
import { GamificationPage } from './GamificationPage';
import { failNextRead, pressRetry } from '@/test/failedRead';

let runtime: WebAppRuntime;

function renderWithProviders(
  ui: Parameters<typeof renderWithBaseProviders>[0],
  options: Parameters<typeof renderWithBaseProviders>[1] = {},
) {
  return renderWithBaseProviders(ui, { ...options, runtime });
}

const level: LevelStanding = {
  userId: 'aaaaaaaa-0000-0000-0000-000000000002',
  currentLevel: 3,
  totalPoints: 340,
  currentLevelMinPoints: 300,
  nextLevelMinPoints: 600,
  pointsToNextLevel: 260,
};

const points: PointsSummary = {
  userId: 'aaaaaaaa-0000-0000-0000-000000000002',
  totalPoints: 340,
  recentTransactions: [
    {
      sourceType: 'PARKING_VERIFIED',
      direction: 'EARNED',
      points: 20,
      relatedSpotId: null,
      createdAt: '2026-06-11T09:00:00Z',
    },
  ],
};

const accessPolicy: GamificationAccessPolicy = {
  userId: 'aaaaaaaa-0000-0000-0000-000000000002',
  currentLevel: 3,
  searchRadiusMeters: 2000,
  resultLimit: 15,
  dailyViewLimit: 100,
  verifiedSpotPriority: true,
  notificationPriority: false,
};

const levels: LevelRule[] = [
  {
    level: 3,
    minPoints: 300,
    maxPoints: 599,
    searchRadiusMeters: 2000,
    resultLimit: 15,
    dailyViewLimit: 100,
    verifiedSpotPriority: true,
    notificationPriority: false,
  },
];

function useGamificationHandlers() {
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/gamification/me/level`, () => HttpResponse.json(level)),
    http.get(`${API_BASE}/gamification/me/points`, () => HttpResponse.json(points)),
    http.get(`${API_BASE}/gamification/me/access-policy`, () => HttpResponse.json(accessPolicy)),
    http.get(`${API_BASE}/gamification/levels`, () => HttpResponse.json(levels)),
  );
}

describe('GamificationPage', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
  });

  it('renders the "Your Impact" page header', async () => {
    useGamificationHandlers();
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    expect(await screen.findByRole('heading', { name: 'Your Impact' })).toBeInTheDocument();
  });

  it('renders the level hero with current level and points-to-next', async () => {
    useGamificationHandlers();
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    expect(await screen.findByRole('heading', { name: 'Level 3' })).toBeInTheDocument();
    expect(screen.getByText(/340 \/ 600 points/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it.each([
    ['tr', '.', ['Toplam 110.100 puan', 'Sonraki seviyeye 18.300 puan (10)', 'Sonraki seviyeye 110.100 / 128.400 puan.', '+1.200', '10.000 m']],
    ['en', ',', ['110,100 total points', '18,300 pts to level 10', '110,100 / 128,400 points toward the next level.', '+1,200', '10,000 m']],
  ] as const)('groups the digits of long numbers (%s)', async (locale, mark, texts) => {
    await withLocale(locale);
    useGamificationHandlers();
    const limits = { searchRadiusMeters: 10_000, resultLimit: 1500, dailyViewLimit: 2500 };
    server.use(
      http.get(`${API_BASE}/gamification/me/level`, () =>
        HttpResponse.json({
          ...level,
          currentLevel: 9,
          totalPoints: 110_100,
          currentLevelMinPoints: 100_000,
          nextLevelMinPoints: 128_400,
          pointsToNextLevel: 18_300,
        }),
      ),
      http.get(`${API_BASE}/gamification/me/points`, () =>
        HttpResponse.json({ ...points, recentTransactions: [{ ...points.recentTransactions[0]!, points: 1200 }] }),
      ),
      http.get(`${API_BASE}/gamification/me/access-policy`, () => HttpResponse.json({ ...accessPolicy, ...limits })),
      http.get(`${API_BASE}/gamification/levels`, () =>
        HttpResponse.json([{ ...levels[0]!, ...limits, level: 9, minPoints: 100_000, maxPoints: 128_399 }]),
      ),
    );
    const { container } = renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    for (const text of texts) expect(await screen.findByText(text)).toBeInTheDocument();
    await waitFor(() => expect(container).toHaveTextContent(`100${mark}000–128${mark}399`));
    // Nothing on the page, the limits and the summary of a level included, is left in one run.
    expect(container.innerHTML.replace(/<[^>]*>/g, ' ')).not.toMatch(/\d{4}/);
  });

  it('keeps the singular of one point', async () => {
    useGamificationHandlers();
    server.use(
      http.get(`${API_BASE}/gamification/me/level`, () => HttpResponse.json({ ...level, totalPoints: 1 })),
    );
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });
    expect(await screen.findByText('1 total point')).toBeInTheDocument();
  });

  it('renders recent activity and current benefits', async () => {
    useGamificationHandlers();
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    expect(await screen.findByText('Spot verified')).toBeInTheDocument();
    expect(screen.getByText('Your current benefits')).toBeInTheDocument();
    expect(screen.getByText('2,000 m')).toBeInTheDocument();
    expect(screen.getByText('Results per search')).toBeInTheDocument();
  });

  it('shows the empty state when there is no point activity', async () => {
    useGamificationHandlers();
    server.use(
      http.get(`${API_BASE}/gamification/me/points`, () =>
        HttpResponse.json({ ...points, recentTransactions: [] }),
      ),
    );
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    expect(await screen.findByText('No point activity yet')).toBeInTheDocument();
  });

  it('shows a zero-point deduction as a plain 0, without a minus sign or the penalty colour', async () => {
    useGamificationHandlers();
    server.use(
      http.get(`${API_BASE}/gamification/me/points`, () =>
        HttpResponse.json({
          ...points,
          recentTransactions: [{ ...points.recentTransactions[0]!, direction: 'DEDUCTED', points: 0 }],
        }),
      ),
    );
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    const badge = await screen.findByText('0', { selector: 'li span' });
    expect(badge).not.toHaveClass('text-error');
    expect(screen.queryByText('−0')).not.toBeInTheDocument();
    const row = badge.closest('li')!;
    expect(row.textContent).not.toContain('remove_circle');
    expect(row.textContent).toContain('radio_button_unchecked');
  });

  // A refund keeps the source of what it undoes, with the opposite direction.
  it.each<[ParkioLocale, string, string, string]>([
    ['en', 'Penalty: fake content', 'Penalty refunded', 'Reward reversed'],
    ['tr', 'Ceza: sahte içerik', 'Ceza iade edildi', 'Ödül geri alındı'],
  ])('says in %s that a refund row gives a penalty back or takes a reward back', async (locale, penalty, refunded, reversed) => {
    await withLocale(locale);
    useGamificationHandlers();
    const row = { relatedSpotId: null, createdAt: '2026-06-11T09:00:00Z' };
    server.use(
      http.get(`${API_BASE}/gamification/me/points`, () =>
        HttpResponse.json({
          ...points,
          recentTransactions: [
            { ...row, sourceType: 'PENALTY_FAKE', direction: 'EARNED', points: 10, refund: true },
            { ...row, sourceType: 'PARKING_CLAIMED', direction: 'DEDUCTED', points: 5, refund: true },
            { ...row, sourceType: 'PENALTY_FAKE', direction: 'DEDUCTED', points: 10 },
          ],
        }),
      ),
    );
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    const rows = (await screen.findAllByText(penalty)).map((label) => label.closest('li')!);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(refunded);
    expect(rows[1]).not.toHaveTextContent(refunded);
    expect(rows[1]).not.toHaveTextContent(reversed);
    expect((await screen.findByText(new RegExp(reversed))).closest('li')).toHaveTextContent('−5');
  });

  it('underlines the in-text "view spot" link, not only on hover (WCAG 1.4.1, CL-F30)', async () => {
    useGamificationHandlers();
    server.use(
      http.get(`${API_BASE}/gamification/me/points`, () =>
        HttpResponse.json({
          ...points,
          recentTransactions: [
            { ...points.recentTransactions[0], relatedSpotId: 'aaaaaaaa-0000-0000-0000-0000000000a1' },
          ],
        }),
      ),
    );
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    const link = await screen.findByRole('link', { name: 'View spot' });
    expect(link).toHaveAttribute('href', '/spots/aaaaaaaa-0000-0000-0000-0000000000a1');
    // A link set apart only by colour fails link-in-text-block; `hover:underline` alone was the defect.
    expect(link.className.split(/\s+/)).toContain('underline');
  });

  it('says that the level limits do not change searches yet, next to each list of them (#811)', async () => {
    useGamificationHandlers();
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    // No service reads the access policy: parking-service caps nearby and municipal searches the
    // same way at every level. The benefits card and the roadmap both list the limits.
    await screen.findByText('2,000 m');
    await screen.findByText('You');
    expect(
      screen.getAllByText(
        'Not applied yet: these level limits and priorities do not change your searches today. Map search offers the same radius and result limits at every level.',
      ),
    ).toHaveLength(2);
  });

  // The rewards that gamification-service seeds (V4__create_reward_rules.sql).
  it.each([
    [
      'en',
      'How to earn points',
      [
        ['Share a valid spot', '+5'],
        ['Your spot gets verified', '+20'],
        ["Verify someone else's spot", '+5'],
        ['Someone takes your spot', '+30'],
        ['Mark that you took a spot', '+10'],
      ],
    ],
    [
      'tr',
      'Nasıl puan kazanılır?',
      [
        ['Geçerli bir park yeri paylaşın', '+5'],
        ['Paylaştığınız yer doğrulansın', '+20'],
        ['Başka bir paylaşımı doğrulayın', '+5'],
        ['Paylaştığınız yer alınsın', '+30'],
        ['Aldığınız yeri işaretleyin', '+10'],
      ],
    ],
  ] as const)('lists the five actions that earn points, with their points (%s, PG-17)', async (locale, title, actions) => {
    await withLocale(locale);
    useGamificationHandlers();
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    for (const [action, points] of actions) {
      expect(screen.getByText(action).closest('li')).toHaveTextContent(`${action}${points}`);
    }
  });

  it('highlights the current level in the roadmap', async () => {
    useGamificationHandlers();
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    // The roadmap marks the caller's current level (3) with a "You" badge.
    expect(await screen.findByText('You')).toBeInTheDocument();
  });

  it("calls no level locked while the caller's own level is not known", async () => {
    useGamificationHandlers();
    const roadmap: LevelRule[] = [1, 2, 3].map((n) => ({ ...levels[0]!, level: n, minPoints: n * 100 }));
    server.use(
      http.get(`${API_BASE}/gamification/levels`, () => HttpResponse.json(roadmap)),
      http.get(`${API_BASE}/gamification/me/level`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'boom'), { status: 500 }),
      ),
    );
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    expect(await screen.findByText('Level 3')).toBeInTheDocument();
    expect(screen.queryByText('Locked')).not.toBeInTheDocument();
  });
});

describe('GamificationPage after a failed read (E2E-WE-41)', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
  });

  it.each([
    ['/gamification/me/level', () => screen.findByRole('heading', { name: 'Level 3' })],
    ['/gamification/me/points', () => screen.findByText('Spot verified')],
    ['/gamification/me/access-policy', () => screen.findByText('2,000 m')],
    ['/gamification/levels', () => screen.findByText('Results per search')],
  ] as const)('offers a retry for %s that refetches it', async (path, shown) => {
    useGamificationHandlers();
    failNextRead(path);
    renderWithProviders(<GamificationPage />, { initialEntries: ['/gamification'] });

    await pressRetry();
    expect(await shown()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
