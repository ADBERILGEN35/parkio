import { act, render, screen, waitFor } from '@testing-library/react';
import { Component, Suspense, createElement, type ReactElement, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROUTE_COMPONENT_KEYS, type RouteComponentKey } from './route-manifest';

/** The file of the sign-in pages: how often it was asked for, under which addresses, and its answer. */
const file = vi.hoisted(() => ({ requests: 0, addresses: [] as string[], fails: false, answer: () => {}, holds: false }));

vi.mock('@/lib/importAgain', async (importOriginal) => {
  const { importAgain } = await importOriginal<typeof import('@/lib/importAgain')>();
  const page = (name: string) => () => <h1>{name}</h1>;
  const pages = Object.fromEntries(
    ['LoginPage', 'RegisterPage', 'ForgotPasswordPage', 'ResetPasswordPage', 'CheckEmailPage', 'VerifyEmailPage'].map(
      (name) => [name, page(name)],
    ),
  );
  const request = async (address: string) => {
    file.requests += 1;
    file.addresses.push(address);
    if (file.holds) await new Promise<void>((resolve) => (file.answer = resolve));
    if (file.fails) throw new TypeError(`Failed to fetch dynamically imported module: ${address}`);
    return pages;
  };
  return { importAgain: () => importAgain(() => request('http://app.test/assets/authPages.js'), request) };
});

const AUTH_PAGES: readonly [RouteComponentKey, string][] = [
  [ROUTE_COMPONENT_KEYS.LOGIN_PAGE, 'LoginPage'],
  [ROUTE_COMPONENT_KEYS.REGISTER_PAGE, 'RegisterPage'],
  [ROUTE_COMPONENT_KEYS.FORGOT_PASSWORD_PAGE, 'ForgotPasswordPage'],
  [ROUTE_COMPONENT_KEYS.RESET_PASSWORD_PAGE, 'ResetPasswordPage'],
  [ROUTE_COMPONENT_KEYS.CHECK_EMAIL_PAGE, 'CheckEmailPage'],
  [ROUTE_COMPONENT_KEYS.VERIFY_EMAIL_PAGE, 'VerifyEmailPage'],
];

let router: typeof import('./create-app-router');
let elements: typeof import('./route-elements');

beforeEach(async () => {
  Object.assign(file, { requests: 0, addresses: [], fails: false, holds: false });
  localStorage.clear();
  // Every test starts as a page load does, with no page file there yet.
  vi.resetModules();
  router = await import('./create-app-router');
  elements = await import('./route-elements');
});

afterEach(() => {
  vi.useRealTimers();
});

class Boundary extends Component<{ children: ReactNode; onError: (error: Error) => void }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    this.props.onError(error);
  }
  render() {
    return this.state.error ? <p role="alert">{this.state.error.message}</p> : this.props.children;
  }
}

/** An app whose session is still being restored, or is known to be none. */
async function appRuntime(restoring: boolean) {
  const { AppRuntimeProvider } = await import('@/app/AppRuntimeProvider');
  const { createTestAppRuntime } = await import('@/test/utils');
  const runtime = createTestAppRuntime();
  runtime.authStore.setState(
    restoring
      ? { bootstrapPending: true, restorePending: false, isAuthenticated: false }
      : { bootstrapPending: false, restorePending: false, lifecycle: 'anonymous' },
  );
  return {
    runtime,
    inRuntime: (page: ReactNode) => <AppRuntimeProvider runtime={runtime}>{page}</AppRuntimeProvider>,
  };
}

/** The sign-in pages that render in their first commit, without their loading state. */
async function shownAtOnce(): Promise<string[]> {
  const { runtime, inRuntime } = await appRuntime(false);
  const shown = AUTH_PAGES.filter(([key]) => {
    const view = render(
      inRuntime(
        <Suspense fallback={<p>Loading</p>}>
          {createElement(elements.ROUTE_ELEMENT_REGISTRY[key].lazyComponent!)}
        </Suspense>,
      ),
    );
    const heading = view.container.querySelector('h1');
    view.unmount();
    return heading !== null;
  });
  runtime.dispose();
  return shown.map(([, name]) => name);
}

/** Whether `promise` is still pending after everything that could run has run. */
async function waits(promise: Promise<void>): Promise<boolean> {
  let settled = false;
  void promise.then(() => (settled = true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return !settled;
}

describe('the sign-in pages as one file on demand', () => {
  it('brings all six with the first one that is asked for, in one request', async () => {
    router.preloadRouteModules(router.compileAppRoutes(), '/login');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(file.requests).toBe(1);
    expect(await shownAtOnce()).toEqual(AUTH_PAGES.map(([, name]) => name));
  });

  it('loads instead of a protected page for a visitor without a session, and not with public Explore', async () => {
    router.preloadRouteModules(router.compileAppRoutes(), '/', { protectedPages: false });
    expect(file.requests).toBe(0);
    router.preloadRouteModules(router.compileAppRoutes(), '/map', { protectedPages: false });
    expect(file.requests).toBe(1);
  });

  it('asks once more under a new address after a failure, and again when a page needs it later', async () => {
    file.fails = true;
    await router.preloadAuthPages();
    expect(file.addresses).toEqual([
      'http://app.test/assets/authPages.js',
      expect.stringMatching(/authPages\.js\?again=\d+$/),
    ]);

    file.fails = false;
    await router.preloadAuthPages();
    expect(await shownAtOnce()).toContain('LoginPage');
  });

  it('shows a page as soon as the file is there, without a suspended loading state that React would hold on to', async () => {
    file.holds = true;
    const suspended: string[] = [];
    function Suspended() {
      suspended.push('fallback');
      return null;
    }
    const { lazyComponent } = elements;
    const page = lazyComponent(
      () => elements.ROUTE_ELEMENT_REGISTRY[ROUTE_COMPONENT_KEYS.LOGIN_PAGE].preload!().then(() => ({ default: () => <h1>Page</h1> })),
      <p>Waiting</p>,
    );
    render(<Suspense fallback={<Suspended />}>{createElement(page.lazyComponent!)}</Suspense>);
    expect(screen.getByText('Waiting')).toBeInTheDocument();
    await vi.waitFor(() => expect(file.requests).toBe(1));

    await act(async () => file.answer());

    expect(screen.getByRole('heading', { name: 'Page' })).toBeInTheDocument();
    expect(suspended).toEqual([]);
  });

  it('hands a page that cannot be loaded to the error boundary', async () => {
    file.fails = true;
    const errors: unknown[] = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const view = await act(async () =>
      render(
        <MemoryRouter>
          <Boundary onError={(error) => errors.push(error)}>
            {createElement(
              elements.lazyComponent(() => Promise.reject(new Error('file gone')), <p>Waiting</p>).lazyComponent!,
            )}
          </Boundary>
        </MemoryRouter>,
      ),
    );
    expect(view.getByRole('alert')).toHaveTextContent('file gone');
    expect(errors).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it.each([
    ['whose map has not arrived', undefined],
    ['in a browser that cannot tell', () => vi.stubGlobal('PerformanceObserver', undefined)],
  ])('arrives by itself after a while with a first page %s', async (_, prepare) => {
    prepare?.();
    vi.useFakeTimers();
    try {
      void router.loadAuthPagesLater();
      await vi.advanceTimersByTimeAsync(router.AUTH_PAGES_DELAY_MS - 1);
      expect(file.requests).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(file.requests).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['maplibre-I2uJBO0M.js', 1],
    ['maplibre-_a-b_c.js', 1],
    // Files that arrive before the library itself, or have only a part of its name.
    ['maplibre-shared-CiQoak8_.js', 0],
    ['maplibre-gl-worker-DGkZWcdy.js', 0],
    ['useMapLibreLocale-XolOfqCy.js', 0],
  ])('arrives right after the map library of the first page: %s', async (name, requests) => {
    vi.useFakeTimers();
    let report: (entries: { name: string }[]) => void = () => undefined;
    const observed: unknown[] = [];
    vi.stubGlobal(
      'PerformanceObserver',
      class {
        constructor(callback: (list: { getEntries: () => { name: string }[] }) => void) {
          report = (entries) => callback({ getEntries: () => entries });
        }
        observe(options: unknown) {
          observed.push(options);
        }
        disconnect() {}
      },
    );
    try {
      void router.loadAuthPagesLater();
      // The library may have arrived before anyone asks.
      expect(observed).toEqual([{ type: 'resource', buffered: true }]);
      report([{ name: 'https://app.test/assets/index.css' }, { name: `https://app.test/assets/${name}` }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(file.requests).toBe(requests);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('what the first render waits for', () => {
  it.each([
    // [address, what the browser is known to hold, waits]
    ['/verify-email', null, true],
    ['/reset-password', 'session', true],
    ['/forgot-password', null, true],
    ['/check-email', null, true],
    // The session is restored first, behind the same loading state.
    ['/login', null, false],
    ['/register', 'session', false],
    ['/map', null, false],
    ['/map', 'session', false],
    // Nothing to restore: the sign-in form was, and is, the first thing on screen.
    ['/login', 'none', true],
    ['/register', 'none', true],
    ['/map', 'none', true],
    // No sign-in page.
    ['/', 'none', false],
    ['/explore', 'none', false],
    ['/terms', 'none', false],
    ['/no-such-page', 'none', false],
  ])('%s in a browser known to hold %s: %s', async (address, hint, expected) => {
    if (hint) localStorage.setItem('parkio.sessionHint', hint);
    file.holds = true;
    const ready = router.firstPageLoaded(address);
    expect(await waits(ready)).toBe(expected);
    file.answer();
    await ready;
  });

  it('does not wait for a file that gets no answer', async () => {
    file.holds = true;
    vi.useFakeTimers();
    let ready = false;
    void router.firstPageLoaded('/verify-email').then(() => (ready = true));
    await vi.advanceTimersByTimeAsync(router.FIRST_PAGE_WAIT_MS - 1);
    expect(ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ready).toBe(true);
  });

  it('goes on when the file cannot be loaded, so that the page can say so', async () => {
    file.fails = true;
    await expect(router.firstPageLoaded('/verify-email')).resolves.toBeUndefined();
  });
});

describe('the loading state of the sign-in pages', () => {
  it.each([
    [ROUTE_COMPONENT_KEYS.LOGIN_PAGE, true],
    [ROUTE_COMPONENT_KEYS.REGISTER_PAGE, true],
    // The page of an e-mail link does not wait for the session.
    [ROUTE_COMPONENT_KEYS.VERIFY_EMAIL_PAGE, false],
  ])('is one element until the file is there and the session is known: %s', async (key, waitsForSession) => {
    const { runtime, inRuntime } = await appRuntime(true);
    file.holds = true;
    render(
      inRuntime(
        <MemoryRouter>{createElement(elements.ROUTE_ELEMENT_REGISTRY[key].lazyComponent!)}</MemoryRouter>,
      ),
    );
    const heading = screen.getByRole('heading');
    await vi.waitFor(() => expect(file.requests).toBe(1));

    await act(async () => file.answer());
    const [, name] = AUTH_PAGES.find(([page]) => page === key)!;
    if (waitsForSession) {
      expect(screen.getByRole('heading')).toBe(heading);
      act(() => runtime.authStore.setState({ bootstrapPending: false, lifecycle: 'anonymous' }));
    }

    expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    runtime.dispose();
  });

  it('already speaks the language of the link', async () => {
    const { useLocaleStore } = await import('@/i18n/localeStore');
    const { AppRuntimeProvider } = await import('@/app/AppRuntimeProvider');
    const { createTestAppRuntime } = await import('@/test/utils');
    const runtime = createTestAppRuntime();
    const before = useLocaleStore.getState().locale;
    const other = before === 'tr' ? 'en' : 'tr';
    const fallback = elements.ROUTE_FALLBACK_REGISTRY.auth as ReactElement;
    const view = render(
      <AppRuntimeProvider runtime={runtime}>
        <MemoryRouter initialEntries={[`/login?lang=${other}`]}>{fallback}</MemoryRouter>
      </AppRuntimeProvider>,
    );
    await waitFor(() => expect(useLocaleStore.getState().locale).toBe(other));
    expect(screen.getByRole('status')).toBeInTheDocument();
    view.unmount();
    runtime.dispose();
  });
});
