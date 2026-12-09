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
const CHUNK_RELOAD_KEY = 'parkio.chunk-reload-attempted';
const MISSING_CHUNK = new TypeError(
  'Failed to fetch dynamically imported module: http://localhost/assets/PublicExplorePage-old.js',
);
const runtimes: WebAppRuntime[] = [];
const originalLocation = window.location;
const reload = vi.fn();

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online });
}

/** The app's own error screen, with both ways on. */
async function expectAppErrorScreen() {
  expect(await screen.findByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reload app' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Go to login' })).toBeInTheDocument();
  expect(screen.queryByText(ROUTER_DEVELOPER_SCREEN)).not.toBeInTheDocument();
}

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
    setOnline(true);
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

    await expectAppErrorScreen();
    expect(reload).not.toHaveBeenCalled();
    expect(reportFrontendError).toHaveBeenCalledWith(
      failure,
      expect.objectContaining({ source: 'react.error-boundary', chunkError: false }),
    );
  });

  it('reloads once for a lazy page whose chunk stays missing, then shows the app error screen', async () => {
    explorePage.load.mockRejectedValue(MISSING_CHUNK);
    const beforeReload = await startApp();

    await beforeReload.openExplore();

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).not.toBeNull();
    expect(screen.queryByText(ROUTER_DEVELOPER_SCREEN)).not.toBeInTheDocument();
    expect(reportFrontendError).toHaveBeenCalledWith(
      MISSING_CHUNK,
      expect.objectContaining({ source: 'react.error-boundary', chunkError: true }),
    );

    // The reload: a new page load in the same tab, where the chunk is still missing.
    beforeReload.unmount();
    const afterReload = await startApp();
    await afterReload.openExplore();

    await expectAppErrorScreen();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // Offline, a reload cannot fetch the page's code: it would swap the app for the browser's
  // offline page. The automatic reload is kept for when the connection is back.
  it('shows the app error screen without reloading for a lazy page opened while offline', async () => {
    explorePage.load.mockRejectedValue(MISSING_CHUNK);
    const app = await startApp();
    setOnline(false);

    await app.openExplore();

    await expectAppErrorScreen();
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBeNull();
    expect(reportFrontendError).toHaveBeenCalledWith(
      MISSING_CHUNK,
      expect.objectContaining({ source: 'react.error-boundary', chunkError: true }),
    );
  });
});
