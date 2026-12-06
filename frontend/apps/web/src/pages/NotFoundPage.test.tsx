import { act, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  createTestAppRuntime,
  createTestQueryClient,
  renderWithProviders,
} from '@/test/utils';
import { NotFoundPage } from './NotFoundPage';

describe('NotFoundPage', () => {
  it('offers login for anonymous users', () => {
    renderWithProviders(<NotFoundPage />, { initialEntries: ['/missing'] });

    expect(screen.getByRole('heading', { name: /page not found/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /go to login/i })).toHaveAttribute('href', '/login');
  });

  it('offers the map for authenticated users', () => {
    renderWithProviders(<NotFoundPage />, {
      authRoles: ['USER'],
      initialEntries: ['/missing'],
    });

    expect(screen.getByRole('link', { name: /go to map/i })).toHaveAttribute('href', '/map');
  });

  // #811: a direct load restores the session; until it settles the page offers neither way on.
  it('offers neither login nor the map while a direct load restores the session', () => {
    const runtime = createTestAppRuntime(createTestQueryClient(), ['/missing'], {
      bootstrapPending: true,
    });
    renderWithProviders(<NotFoundPage />, { initialEntries: ['/missing'], runtime });

    expect(screen.getByRole('heading', { name: /page not found/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /go to login/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /go to map/i })).not.toBeInTheDocument();

    act(() => {
      const store = runtime.authStore.getState();
      store.restoreSession(store.sessionEpoch, 'restored-token', {
        id: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
        email: 'driver@parkio.dev',
        status: 'ACTIVE',
        roles: ['USER'],
      });
    });

    expect(screen.getByRole('link', { name: /go to map/i })).toHaveAttribute('href', '/map');
    expect(screen.queryByRole('link', { name: /go to login/i })).not.toBeInTheDocument();
  });

  it('offers login once the restore finds no session', () => {
    const runtime = createTestAppRuntime(createTestQueryClient(), ['/missing'], {
      bootstrapPending: true,
    });
    renderWithProviders(<NotFoundPage />, { initialEntries: ['/missing'], runtime });

    act(() => runtime.authStore.getState().endBootstrap());

    expect(screen.getByRole('link', { name: /go to login/i })).toHaveAttribute('href', '/login');
  });
});
