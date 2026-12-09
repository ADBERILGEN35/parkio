import { QueryClient } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createWebAppRuntime, type WebAppRuntime } from '@/app/runtime';
import { createMemoryAppRouter } from '@/routing/create-app-router';

const explorePage = vi.hoisted(() => ({
  load: vi.fn<() => Promise<{ default: ComponentType }>>(),
}));
const reportFrontendError = vi.hoisted(() => vi.fn());

vi.mock('@/observability/errorReporting', () => ({ reportFrontendError }));
vi.mock('@/routing/route-elements', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/routing/route-elements')>();
  const { lazy } = await import('react');
  return {
    ...original,
    ROUTE_ELEMENT_REGISTRY: {
      ...original.ROUTE_ELEMENT_REGISTRY,
      'public-explore-page': {
        // A new lazy component per router: React keeps the outcome of a lazy component's load.
        get lazyComponent() {
          return lazy(() => explorePage.load());
        },
      },
    },
  };
});

const ROUTER_DEVELOPER_SCREEN = /unexpected application error/i;
const runtimes: WebAppRuntime[] = [];
const originalLocation = window.location;
const reload = vi.fn();

/** The app as a page load starts it: on the sign-in page, healthy, before a lazy page is opened. */
async function startApp() {
  const runtime = createWebAppRuntime({
    baseURL: 'http://localhost/api/v1',
    queryClient: new QueryClient(),
    createRouter: () => createMemoryAppRouter({ initialEntries: ['/login'] }),
  });
  runtimes.push(runtime);
  const view = render(<App runtime={runtime} />);
  await screen.findByRole('heading', { name: 'Welcome back' });
  return { ...view, openExplore: () => act(() => runtime.router.navigate('/explore')) };
}

describe('App route failures', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    sessionStorage.clear();
    reload.mockReset();
    reportFrontendError.mockReset();
    explorePage.load.mockReset();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload },
    });
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleError.mockRestore();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    runtimes.splice(0).forEach((runtime) => runtime.dispose());
  });

  it('shows the app error screen and reports the error when a page throws while rendering', async () => {
    const failure = new Error('render failed');
    explorePage.load.mockResolvedValue({
      default: () => {
        throw failure;
      },
    });
    const app = await startApp();

    await app.openExplore();

    expect(await screen.findByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload app' })).toBeInTheDocument();
    expect(screen.queryByText(ROUTER_DEVELOPER_SCREEN)).not.toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    expect(reportFrontendError).toHaveBeenCalledWith(
      failure,
      expect.objectContaining({ source: 'react.error-boundary', chunkError: false }),
    );
  });

  it('reloads once for a lazy page whose chunk stays missing, then shows the app error screen', async () => {
    explorePage.load.mockRejectedValue(
      new TypeError(
        'Failed to fetch dynamically imported module: http://localhost/assets/PublicExplorePage-old.js',
      ),
    );
    const beforeReload = await startApp();

    await beforeReload.openExplore();

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(ROUTER_DEVELOPER_SCREEN)).not.toBeInTheDocument();

    // The reload: a new page load in the same tab, where the chunk is still missing.
    beforeReload.unmount();
    const afterReload = await startApp();
    await afterReload.openExplore();

    expect(await screen.findByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.queryByText(ROUTER_DEVELOPER_SCREEN)).not.toBeInTheDocument();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
