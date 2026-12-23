import { act, render, screen } from '@testing-library/react';
import { Component, Suspense, createElement, type ComponentType, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { compileAppRoutes, createAppRouter, preloadRouteModules } from './create-app-router';
import { ROUTE_ELEMENT_REGISTRY, lazyComponent } from './route-elements';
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

/** The file of the reports page: its own address never answers, as Chromium behaves after one failure. */
const reports = vi.hoisted(() => ({ served: false, addresses: [] as string[] }));
vi.mock('@/pages/ReportsPage', () => {
  throw new TypeError('Failed to fetch dynamically imported module: http://app.test/assets/ReportsPage.js');
});
vi.mock('@/lib/importAgain', async (importOriginal) => {
  const { importNamed } = await importOriginal<typeof import('@/lib/importAgain')>();
  return {
    importNamed: (load: () => Promise<Record<string, unknown>>, name: string) =>
      importNamed(load, name, async (address) => {
        reports.addresses.push(address);
        if (!reports.served) throw new TypeError(`Failed to fetch dynamically imported module: ${address}`);
        return { ReportsPage: () => <h1>Reports page</h1> };
      }),
  };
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

  it('opens a page whose early load failed, once its file can be fetched again', async () => {
    const registration = ROUTE_ELEMENT_REGISTRY[ROUTE_COMPONENT_KEYS.REPORTS_PAGE];
    registration.preload?.();
    await vi.waitFor(() => expect(reports.addresses).toHaveLength(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    reports.served = true;
    await renderInBoundary(registration.lazyComponent!);

    expect(await screen.findByRole('heading', { name: 'Reports page' })).toBeInTheDocument();
    expect(reports.addresses[1]).toMatch(/\/assets\/ReportsPage\.js\?again=\d+$/);
    expect(reports.addresses[1]).not.toBe(reports.addresses[0]);
  });

  it('reports a failed load to the error boundary, and a later preload recovers', async () => {
    let attempts = 0;
    const registration = lazyComponent(() => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error('chunk failed'))
        : Promise.resolve({ default: () => <h1>Recovered page</h1> });
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const first = await renderInBoundary(registration.lazyComponent!);
      expect(screen.getByRole('alert')).toHaveTextContent('chunk failed');
      first.unmount();

      registration.preload?.();
      await act(async () => {
        await Promise.resolve();
      });
      await renderInBoundary(registration.lazyComponent!);
      expect(screen.getByRole('heading', { name: 'Recovered page' })).toBeInTheDocument();
      expect(attempts).toBe(2);
    } finally {
      consoleError.mockRestore();
    }
  });
});

class Boundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    return this.state.error ? <p role="alert">{this.state.error.message}</p> : this.props.children;
  }
}

async function renderInBoundary(page: ComponentType) {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(
      <Boundary>
        <Suspense fallback={<p>Loading</p>}>{createElement(page)}</Suspense>
      </Boundary>,
    );
  });
  return result;
}
