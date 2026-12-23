import type { AuthRoleName } from '@parkio/types';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { I18nextProvider } from 'react-i18next';
import { RouterProvider } from 'react-router-dom';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AppRuntimeProvider } from '@/app/AppRuntimeProvider';
import i18n from '@/i18n';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { DisposeTestRuntime } from '@/test/DisposeTestRuntime';
import {
  createTestAppRuntimeWithAppRouter,
  signInAs,
} from '@/test/utils';

// The authenticated root redirect lands on /map; the real MapPage pulls in
 // maplibre, which jsdom cannot render. The stub keeps this a routing test.
vi.mock('@/pages/MapPage', () => ({
  MapPage: () => <div>Map page stub</div>,
}));
vi.mock('@/pages/PublicExplorePage', () => ({
  PublicExplorePage: () => <div>Public explore page stub</div>,
}));

// A page load asks for a file; here the first one would also wait until it is compiled.
beforeAll(() => import('@/pages/authPages'));

function renderAt(path: string, roles?: AuthRoleName[]) {
  const runtime = createTestAppRuntimeWithAppRouter(undefined, [path]);
  if (roles) signInAs(runtime, roles);
  render(
    <I18nextProvider i18n={i18n}>
      <AppRuntimeProvider runtime={runtime}>
        <DisposeTestRuntime runtime={runtime} />
        <QueryClientProvider client={runtime.queryClient}>
          <RouterProvider router={runtime.router} useTransitions={false} />
        </QueryClientProvider>
      </AppRuntimeProvider>
    </I18nextProvider>,
  );
  return runtime.router;
}

describe('default route (/)', () => {
  it('sends unauthenticated visitors to public Explore instead of a login wall', async () => {
    const router = renderAt('/');

    expect(await screen.findByText('Public explore page stub')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/explore');
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
  });

  it('sends authenticated users to the map product home', async () => {
    // The AppShell's unread badge reads the unread count as soon as /map renders.
    server.use(
      http.get(`${API_BASE}/notifications/me/unread-count`, () => HttpResponse.json({ count: 0 })),
    );
    const router = renderAt('/', ['USER']);

    expect(await screen.findByText('Map page stub')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/map');
  });

  it('keeps registration reachable from the login entry', async () => {
    renderAt('/login');

    const registerLink = await screen.findByRole('link', { name: 'Create account' });
    expect(registerLink).toHaveAttribute('href', '/register');
  });

  it('exposes an Explore escape hatch on the login page', async () => {
    renderAt('/login');

    const exploreLink = await screen.findByRole('link', {
      name: 'Explore without an account',
    });
    expect(exploreLink).toHaveAttribute('href', '/explore');
  });
});

describe('public explore route', () => {
  it('is independently reachable without authentication and does not redirect to login', async () => {
    const router = renderAt('/explore');

    expect(await screen.findByText('Public explore page stub')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/explore');
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
  });
});

// E2E-WA-14: the router shows the sign-in page for /LOGIN, so the tab names that page, not a missing one.
describe('letter case in a path', () => {
  it('names the sign-in page in the tab title when its path is typed in capitals', async () => {
    renderAt('/LOGIN');

    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Parkio — Login'));
  });
});

// D-P15 (WAUTH-09): before, the page stayed open and every call failed as expired.
describe('a session whose renewal the server refuses', () => {
  it('goes to the sign-in page, which says the session could not be renewed', async () => {
    server.use(
      http.get(`${API_BASE}/notifications/me/unread-count`, () =>
        HttpResponse.json(apiErrorBody('INVALID_TOKEN', 'expired'), { status: 401 }),
      ),
      http.post(`${API_BASE}/auth/refresh-token`, () =>
        HttpResponse.json(apiErrorBody('FORBIDDEN', 'forbidden'), { status: 403 }),
      ),
    );
    const router = renderAt('/map', ['USER']);

    expect(
      await screen.findByText('Your session could not be renewed. Please sign in again.'),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
  });
});
