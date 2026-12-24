import type { AuthRoleName } from '@parkio/types';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { Route, RouterProvider, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AppRuntimeProvider } from '@/app/AppRuntimeProvider';
import { createWebAppRuntime } from '@/app/runtime';
import i18n from '@/i18n';
import { createMemoryAppRouter } from '@/routing/create-app-router';
import { DisposeTestRuntime } from '@/test/DisposeTestRuntime';
import { renderWithProviders, signInAs, withLocale } from '@/test/utils';
import { AccessDeniedPage } from './AccessDeniedPage';

describe('AccessDeniedPage (E2E-WD-01)', () => {
  it('is a main landmark with the way back and the way to the map', async () => {
    renderWithProviders(
      <Routes>
        <Route path="/profile" element={<p>Profile page</p>} />
        <Route path="/admin" element={<AccessDeniedPage requirement="admin" />} />
      </Routes>,
      { authRoles: ['USER'], initialEntries: ['/profile', '/admin'] },
    );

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

  // The card was headed "Yasak" / "Forbidden" (AY-24).
  it.each([
    ['tr', 'Bu sayfa hesabınıza açık değil'],
    ['en', 'Your account cannot open this page'],
  ] as const)('says in a sentence what is refused (%s)', async (locale, sentence) => {
    await withLocale(locale);
    renderWithProviders(<AccessDeniedPage requirement="admin" />, { authRoles: ['USER'] });

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(sentence);
  });
});

/**
 * D955-01: the route guard renders the page instead of the route's own tree, so nothing around it
 * is a main landmark: the page must bring its own, exactly one, in every way it is reached.
 */
describe('AccessDeniedPage through the real route tree', () => {
  it.each<[string, AuthRoleName[], string]>([
    ['/admin', ['USER'], 'This area requires an admin role.'],
    ['/admin', ['MODERATOR'], 'This area requires an admin role.'],
    ['/analytics', ['USER'], 'This area requires an admin role.'],
    ['/moderation', ['USER'], 'This area requires a moderator or admin role.'],
  ])('has one main landmark with the refusal on %s as %j', async (path, roles, sentence) => {
    const runtime = createWebAppRuntime({
      baseURL: 'http://api.test/api/v1',
      createRouter: () => createMemoryAppRouter({ initialEntries: [path] }),
    });
    signInAs(runtime, roles);
    render(
      <I18nextProvider i18n={i18n}>
        <AppRuntimeProvider runtime={runtime}>
          <DisposeTestRuntime runtime={runtime} />
          <RouterProvider router={runtime.router} useTransitions={false} />
        </AppRuntimeProvider>
      </I18nextProvider>,
    );

    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('main')).toHaveTextContent(sentence);
  });
});
