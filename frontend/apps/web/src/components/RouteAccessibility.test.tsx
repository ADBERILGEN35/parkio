import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { RouteAccessibility } from './RouteAccessibility';

function TestRoutes({ initialPath }: { initialPath: string }) {
  return (
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route element={<RouteAccessibility />}>
          <Route path="/login" element={<main><h1>Welcome back</h1></main>} />
          <Route path="/map" element={<main><h1>Find parking</h1></main>} />
          <Route path="*" element={<main><h1>Test route</h1></main>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

describe('RouteAccessibility', () => {
  it('sets a meaningful document title', async () => {
    render(<TestRoutes initialPath="/login" />);

    await waitFor(() => expect(document.title).toBe('Parkio — Login'));
  });

  it('updates document title when the language changes', async () => {
    const i18n = (await import('@/i18n')).default;
    render(<TestRoutes initialPath="/login" />);

    await waitFor(() => expect(document.title).toBe('Parkio — Login'));
    await act(async () => {
      await i18n.changeLanguage('tr');
    });
    await waitFor(() => expect(document.title).toBe('Parkio — Giriş'));
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    await waitFor(() => expect(document.title).toBe('Parkio — Login'));
  });

  it.each([
    ['/admin', 'Parkio — Admin dashboard', 'Parkio — Yönetim paneli'],
    ['/admin/users', 'Parkio — Users', 'Parkio — Kullanıcılar'],
    [
      '/admin/users/6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
      'Parkio — User',
      'Parkio — Kullanıcı',
    ],
    ['/admin/security', 'Parkio — Security', 'Parkio — Güvenlik'],
    ['/admin/moderation', 'Parkio — Moderation', 'Parkio — Moderasyon'],
    ['/admin/analytics', 'Parkio — Analytics', 'Parkio — Analitik'],
    ['/admin/audit', 'Parkio — Audit trail', 'Parkio — Denetim izi'],
    ['/admin/system', 'Parkio — System', 'Parkio — Sistem'],
  ])(
    'sets the manifest-owned localized title for %s',
    async (path, englishTitle, turkishTitle) => {
      const i18n = (await import('@/i18n')).default;
      await act(async () => {
        await i18n.changeLanguage('en');
      });
      render(<TestRoutes initialPath={path} />);

      await waitFor(() => expect(document.title).toBe(englishTitle));
      await act(async () => {
        await i18n.changeLanguage('tr');
      });
      await waitFor(() => expect(document.title).toBe(turkishTitle));
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    },
  );

  it('moves focus to the page heading after navigation render', async () => {
    render(<TestRoutes initialPath="/map" />);

    const heading = await screen.findByRole('heading', { name: 'Find parking' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });
});

/**
 * #740: the protected pages are lazy, so the first frame after a navigation can find only the
 * Suspense fallback. React replaces the fallback when the chunk arrives, and focus on it would fall
 * back to <body>.
 */
describe('RouteAccessibility on a lazy route', () => {
  function LoadedProfile() {
    return (
      <main>
        <h1>Your profile</h1>
      </main>
    );
  }

  function renderLazyProfile(fallback: ReactNode) {
    let deliver: (module: { default: ComponentType }) => void = () => undefined;
    const chunk = new Promise<{ default: ComponentType }>((resolve) => {
      deliver = resolve;
    });
    const LazyProfile = lazy(() => chunk);
    render(
      <MemoryRouter initialEntries={['/profile']}>
        <Routes>
          <Route element={<RouteAccessibility />}>
            <Route
              path="/profile"
              element={
                <>
                  <nav>
                    <a href="/map">Map</a>
                  </nav>
                  <Suspense fallback={fallback}>
                    <LazyProfile />
                  </Suspense>
                </>
              }
            />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    return {
      /** The route's chunk arrives. */
      deliverChunk: () =>
        act(async () => {
          deliver({ default: LoadedProfile });
          await chunk;
        }),
    };
  }

  /** Waits for the frame in which the route takes focus. */
  async function nextFrame() {
    await act(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())));
  }

  it.each([
    ['with a heading', <h1 key="fallback">Loading…</h1>],
    ['without one', <p key="fallback">Loading…</p>],
  ])(
    'moves focus to the page when its chunk arrives after the first frame (fallback %s)',
    async (_label, fallback) => {
      const { deliverChunk } = renderLazyProfile(fallback);
      await nextFrame();
      expect(screen.queryByRole('heading', { name: 'Your profile' })).not.toBeInTheDocument();

      await deliverChunk();

      const page = await screen.findByRole('heading', { name: 'Your profile' });
      await waitFor(() => expect(page).toHaveFocus());
    },
  );

  it('leaves focus where the user moved it while the chunk loads', async () => {
    const { deliverChunk } = renderLazyProfile(<h1>Loading…</h1>);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Loading…' })).toHaveFocus());
    const map = screen.getByRole('link', { name: 'Map' });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab' });
    map.focus();

    await deliverChunk();
    await screen.findByRole('heading', { name: 'Your profile' });
    await nextFrame();

    expect(map).toHaveFocus();
  });
});
