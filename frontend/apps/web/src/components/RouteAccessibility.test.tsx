import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Link, MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { RouteAccessibility } from './RouteAccessibility';
import { focusPageContent } from './routeFocus';
import { createTestAppRuntime, createTestQueryClient, renderWithProviders } from '@/test/utils';

function TestRoutes({ initialPath }: { initialPath: string }) {
  return (
    <MemoryRouter initialEntries={[initialPath]} useTransitions={false}>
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
  it('keeps the suspended title on every path while the account is not active', async () => {
    const runtime = createTestAppRuntime(createTestQueryClient(), ['/map']);
    runtime.authStore.getState().markAccountRestricted('ACCOUNT_NOT_ACTIVE');
    renderWithProviders(
      <Routes>
        <Route element={<RouteAccessibility />}>
          <Route path="/map" element={<Link to="/profile">Profile</Link>} />
          <Route path="/profile" element={<main><h1>Profile</h1></main>} />
        </Route>
      </Routes>,
      { initialEntries: ['/map'], runtime },
    );

    await waitFor(() => expect(document.title).toBe('Parkio — Account not active'));
    fireEvent.click(screen.getByRole('link', { name: 'Profile' }));
    expect(await screen.findByRole('heading', { name: 'Profile' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Parkio — Account not active'));
  });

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
    // The tab does not know who told of the car park (LK-26).
    ['/facilities/70db58f2-4cca-4010-9315-fa46b30fba1e', 'Parkio — Car Park', 'Parkio — Otopark'],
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

  describe('before the first frame', () => {
    /** A page with a field, and a navigation bar that stays on every page. */
    function renderWithNavigation(initialPath: string) {
      render(
        <MemoryRouter initialEntries={[initialPath]} useTransitions={false}>
          <Routes>
            <Route element={<RouteAccessibility />}>
              <Route
                element={
                  <>
                    <nav>
                      <Link to="/login">Sign in</Link>
                    </nav>
                    <Outlet />
                  </>
                }
              >
                <Route path="/map" element={<main><h1>Find parking</h1></main>} />
                <Route path="/login" element={<main><h1>Welcome back</h1><input aria-label="Password" /></main>} />
              </Route>
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    }

    function followLink() {
      const link = screen.getByRole('link', { name: 'Sign in' });
      link.focus();
      fireEvent.click(link);
      return link;
    }

    /** The frame asked for here comes after the one in which the route takes the focus. */
    const firstFrame = () =>
      act(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())));

    it.each(['on a page load', 'after a link'])('leaves the focus in the field chosen %s', async (arrival) => {
      renderWithNavigation(arrival === 'after a link' ? '/map' : '/login');
      if (arrival === 'after a link') followLink();

      const field = screen.getByLabelText('Password');
      field.focus();
      await firstFrame();

      expect(field).toHaveFocus();
    });

    it('takes the focus from the link that was pressed, also when the link stays', async () => {
      renderWithNavigation('/map');
      const link = followLink();
      expect(link).toHaveFocus();

      await firstFrame();

      expect(link).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Welcome back' })).toHaveFocus();
    });

    it('takes the focus when nothing has it any more', async () => {
      renderWithNavigation('/map');
      followLink().blur();
      expect(document.body).toHaveFocus();

      await firstFrame();

      expect(screen.getByRole('heading', { name: 'Welcome back' })).toHaveFocus();
    });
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
    const view = render(
      <MemoryRouter initialEntries={['/profile']} useTransitions={false}>
        <Routes>
          <Route element={<RouteAccessibility />}>
            <Route
              path="/profile"
              element={
                <>
                  <nav>
                    <Link to="/map">Map</Link>
                  </nav>
                  <Suspense fallback={fallback}>
                    <LazyProfile />
                  </Suspense>
                </>
              }
            />
            <Route path="/map" element={<main><h1>Find parking</h1></main>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    return {
      unmount: view.unmount,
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

  // The "Try again" of a failed read gives its focus to the page like this when it goes away.
  it('goes on to the page when the app itself focused the loading page before the first frame', async () => {
    const { deliverChunk } = renderLazyProfile(<h1>Loading…</h1>);
    focusPageContent();
    expect(screen.getByRole('heading', { name: 'Loading…' })).toHaveFocus();
    await nextFrame();

    await deliverChunk();

    expect(await screen.findByRole('heading', { name: 'Your profile' })).toHaveFocus();
  });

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

  // #755: only a key that moves focus ends following; Shift or a shortcut left focus on <body>.
  it.each(['Shift', 'Control', 'Alt', 'Meta', 'PageDown'])(
    'keeps following when %s is pressed while the chunk loads',
    async (key) => {
      const { deliverChunk } = renderLazyProfile(<h1>Loading…</h1>);
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Loading…' })).toHaveFocus());
      fireEvent.keyDown(document.activeElement ?? document.body, { key });
      fireEvent.keyUp(document.activeElement ?? document.body, { key });

      await deliverChunk();

      const page = await screen.findByRole('heading', { name: 'Your profile' });
      await waitFor(() => expect(page).toHaveFocus());
    },
  );
});

/**
 * #755: a follower that outlives its page would move focus in the next page's DOM, and the global
 * afterEach in `src/test/setup.ts` stops followers, which would hide one. These tests check what the
 * follower holds before that runs: its MutationObserver on <body>, its 10 s timer, and its capture
 * listeners on the document.
 */
describe('RouteAccessibility releases the focus follower', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Records what a follower holds, and what is still held. */
  function trackFollowers() {
    const realObserve = MutationObserver.prototype.observe;
    const realDisconnect = MutationObserver.prototype.disconnect;
    const observers = new Map<MutationObserver, { disconnected: boolean }>();
    vi.spyOn(MutationObserver.prototype, 'observe').mockImplementation(function (
      this: MutationObserver,
      target: Node,
      options?: MutationObserverInit,
    ) {
      // The follower watches the DOM tree of <body>; testing-library's waitFor also watches attributes.
      if (target === document.body && options?.childList && options.subtree && !options.attributes) {
        observers.set(this, { disconnected: false });
      }
      return realObserve.call(this, target, options);
    });
    vi.spyOn(MutationObserver.prototype, 'disconnect').mockImplementation(function (this: MutationObserver) {
      const entry = observers.get(this);
      if (entry) entry.disconnected = true;
      return realDisconnect.call(this);
    });
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    const addListener = vi.spyOn(document, 'addEventListener');
    const removeListener = vi.spyOn(document, 'removeEventListener');

    return {
      /** Followers started so far, oldest first, each with whether it still holds anything. */
      followers: () => [...observers.values()],
      /** What is still held: observers, follow timers (10 s) and capture listeners. */
      held: () => {
        const timers = setTimeoutSpy.mock.calls.flatMap((call, index) =>
          call[1] === 10_000 ? [setTimeoutSpy.mock.results[index]?.value as number] : [],
        );
        const cleared = new Set(clearTimeoutSpy.mock.calls.map((call) => call[0]));
        const listeners = addListener.mock.calls.filter(([, , options]) => options === true);
        const removed = removeListener.mock.calls.filter(([, , options]) => options === true);
        return {
          observers: [...observers.values()].filter((entry) => !entry.disconnected).length,
          timers: timers.filter((id) => !cleared.has(id)).length,
          listeners: listeners.filter(
            ([type, listener]) => !removed.some(([t, l]) => t === type && l === listener),
          ).length,
        };
      },
    };
  }

  /** A lazy profile page whose chunk never arrives, with a link to an eager map page. */
  function renderLoadingProfile() {
    const LazyProfile = lazy(() => new Promise<{ default: ComponentType }>(() => undefined));
    return render(
      <MemoryRouter initialEntries={['/profile']} useTransitions={false}>
        <Routes>
          <Route element={<RouteAccessibility />}>
            <Route
              path="/profile"
              element={
                <>
                  <nav>
                    <Link to="/map">Map</Link>
                  </nav>
                  <Suspense fallback={<h1>Loading…</h1>}>
                    <LazyProfile />
                  </Suspense>
                </>
              }
            />
            <Route path="/map" element={<main><h1>Find parking</h1></main>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  }

  it('stops following the page left behind on the next navigation', async () => {
    const tracker = trackFollowers();
    renderLoadingProfile();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Loading…' })).toHaveFocus());
    expect(tracker.followers()).toHaveLength(1);
    const oneFollower = tracker.held();
    expect(oneFollower.listeners).toBeGreaterThan(0);

    // A click, not a pointer press: only the navigation can stop the profile's follower here.
    fireEvent.click(screen.getByRole('link', { name: 'Map' }));

    const map = await screen.findByRole('heading', { name: 'Find parking' });
    await waitFor(() => expect(map).toHaveFocus());
    const [profile, mapFollower] = tracker.followers();
    expect(profile?.disconnected).toBe(true);
    expect(mapFollower?.disconnected).toBe(false);
    // The profile's follower released everything: what is held is one follower's worth, the map's.
    expect(tracker.held()).toEqual(oneFollower);
  });

  it('stops following on unmount, leaving no observer, timer or listener behind', async () => {
    const tracker = trackFollowers();
    const { unmount } = renderLoadingProfile();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Loading…' })).toHaveFocus());
    expect(tracker.held()).toMatchObject({ observers: 1, timers: 1 });
    expect(tracker.held().listeners).toBeGreaterThan(0);

    unmount();

    expect(tracker.held()).toEqual({ observers: 0, timers: 0, listeners: 0 });
    // And nothing moves focus afterwards: a heading appears while focus is on <body>.
    const heading = document.createElement('h1');
    heading.textContent = 'Somewhere else';
    await act(async () => {
      document.body.append(heading);
    });
    expect(document.body).toHaveFocus();
    heading.remove();
  });
});
