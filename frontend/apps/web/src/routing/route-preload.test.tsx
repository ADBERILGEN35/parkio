import { act, render, screen } from '@testing-library/react';
import { Suspense, createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { compileAppRoutes, createAppRouter, preloadRouteModules } from './create-app-router';
import { ROUTE_ELEMENT_REGISTRY } from './route-elements';
import { ROUTE_COMPONENT_KEYS } from './route-manifest';

const loads = vi.hoisted(() => ({ leaderboard: 0, notifications: 0, gamification: 0 }));

vi.mock('@/pages/LeaderboardPage', () => {
  loads.leaderboard += 1;
  return { LeaderboardPage: () => <h1>Leaderboard page</h1> };
});
vi.mock('@/pages/GamificationPage', () => {
  loads.gamification += 1;
  return { GamificationPage: () => <h1>Gamification page</h1> };
});
vi.mock('@/pages/NotificationsPage', () => {
  loads.notifications += 1;
  return { NotificationsPage: () => <h1>Notifications page</h1> };
});

describe('route module preloading', () => {
  it('loads the module of the page a path opens, and of no other page', async () => {
    preloadRouteModules(compileAppRoutes(), '/leaderboard');
    await vi.dynamicImportSettled();
    expect(loads).toEqual({ leaderboard: 1, notifications: 0, gamification: 0 });
  });

  it('starts loading a page when its link is pressed', async () => {
    const router = createAppRouter();
    const link = document.body.appendChild(document.createElement('a'));
    link.href = '/gamification';
    try {
      link.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      await vi.dynamicImportSettled();
      expect(loads.gamification).toBe(1);
    } finally {
      link.remove();
      router.dispose();
    }
  });

  it('renders a preloaded page in its first commit, without the fallback', async () => {
    const registration = ROUTE_ELEMENT_REGISTRY[ROUTE_COMPONENT_KEYS.LEADERBOARD_PAGE];
    registration.preload?.();
    await vi.dynamicImportSettled();

    const committed: string[] = [];
    function Fallback() {
      committed.push('fallback');
      return <p>Loading</p>;
    }
    act(() => {
      render(
        <Suspense fallback={<Fallback />}>{createElement(registration.lazyComponent!)}</Suspense>,
      );
    });
    expect(screen.getByRole('heading', { name: 'Leaderboard page' })).toBeInTheDocument();
    expect(committed).toEqual([]);
  });

  it('still renders a page that was not preloaded, after the fallback', async () => {
    const { lazyComponent } = ROUTE_ELEMENT_REGISTRY[ROUTE_COMPONENT_KEYS.NOTIFICATIONS_PAGE];
    const committed: string[] = [];
    function Fallback() {
      committed.push('fallback');
      return <p>Loading</p>;
    }
    await act(async () => {
      render(<Suspense fallback={<Fallback />}>{createElement(lazyComponent!)}</Suspense>);
    });
    expect(committed).toContain('fallback');
    expect(screen.getByRole('heading', { name: 'Notifications page' })).toBeInTheDocument();
  });
});
