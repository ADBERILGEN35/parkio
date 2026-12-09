import { act, render, screen } from '@testing-library/react';
import { Suspense, createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ROUTE_COMPONENT_KEYS, type RouteComponentKey } from './route-manifest';

let releaseCatalogues: () => void = () => undefined;
const catalogues = vi.hoisted(() => ({ calls: 0 }));

vi.mock('@/i18n/catalogueBackend', () => ({
  loadStaffCatalogues: () => {
    catalogues.calls += 1;
    return new Promise<void>((resolve) => {
      releaseCatalogues = resolve;
    });
  },
}));
vi.mock('@/pages/admin/AdminShell', () => ({ AdminShell: () => <p>admin shell</p> }));
vi.mock('@/pages/admin/AdminUsersPage', () => ({ AdminUsersPage: () => <p>admin users</p> }));
vi.mock('@/pages/ModerationPage', () => ({ ModerationPage: () => <p>moderation</p> }));
vi.mock('@/pages/MapPage', () => ({ MapPage: () => <p>map</p> }));

const { ROUTE_ELEMENT_REGISTRY } = await import('./route-elements');

async function renderRoute(key: RouteComponentKey) {
  const component = ROUTE_ELEMENT_REGISTRY[key].lazyComponent!;
  render(<Suspense fallback={<p>loading</p>}>{createElement(component)}</Suspense>);
  // Let the page module arrive; the catalogues are still on their way.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('staff routes and their catalogues', () => {
  it.each([
    [ROUTE_COMPONENT_KEYS.ADMIN_SHELL, 'admin shell'],
    [ROUTE_COMPONENT_KEYS.ADMIN_USERS_PAGE, 'admin users'],
    [ROUTE_COMPONENT_KEYS.MODERATION_PAGE, 'moderation'],
  ])('renders %s only once the staff catalogues are loaded', async (key, text) => {
    await renderRoute(key);
    expect(screen.getByText('loading')).toBeInTheDocument();
    expect(screen.queryByText(text)).not.toBeInTheDocument();

    await act(async () => releaseCatalogues());

    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('does not load the staff catalogues for other pages', async () => {
    const before = catalogues.calls;
    await renderRoute(ROUTE_COMPONENT_KEYS.MAP_PAGE);
    expect(await screen.findByText('map')).toBeInTheDocument();
    expect(catalogues.calls).toBe(before);
  });
});
