import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import { AccessDeniedPage } from './AccessDeniedPage';

describe('AccessDeniedPage (E2E-WD-01)', () => {
  it('sits in the shell main landmark with the way back and the way to the map', async () => {
    renderWithProviders(
      <Routes>
        <Route path="/profile" element={<p>Profile page</p>} />
        {/* RoutePolicyBoundary renders the page inside AppShell's <main>. */}
        <Route path="/admin" element={<main><AccessDeniedPage requirement="admin" /></main>} />
      </Routes>,
      { authRoles: ['USER'], initialEntries: ['/profile', '/admin'] },
    );

    // One main landmark: the page must not nest a second one inside the shell's.
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('main')).toHaveTextContent('This area requires an admin role.');
    expect(screen.getByRole('link', { name: 'Go to map' })).toHaveAttribute('href', '/map');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back' }));

    expect(await screen.findByText('Profile page')).toBeInTheDocument();
  });

  it('offers no way back when the refused page opened the tab', () => {
    renderWithProviders(<AccessDeniedPage requirement="privileged" />, {
      authRoles: ['USER'],
      initialEntries: ['/moderation'],
    });

    expect(screen.getByText('This area requires a moderator or admin role.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to map' })).toBeInTheDocument();
  });
});
