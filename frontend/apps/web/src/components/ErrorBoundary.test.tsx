import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthStore, type AuthStore } from '@/auth/auth-store';
import { ErrorBoundary, __privateErrorBoundary } from './ErrorBoundary';

const reportFrontendError = vi.fn();

vi.mock('@/observability/errorReporting', () => ({
  reportFrontendError: (...args: unknown[]) => reportFrontendError(...args),
}));

function ThrowingChild({ error }: { error: Error }): never {
  throw error;
}

function mockLocation() {
  const original = window.location;
  const reload = vi.fn();
  const assign = vi.fn();

  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...original, reload, assign },
  });

  return { reload, assign, restore: () => Object.defineProperty(window, 'location', { value: original }) };
}

describe('ErrorBoundary', () => {
  let authStore: AuthStore;
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    authStore = createAuthStore();
    sessionStorage.clear();
    reportFrontendError.mockReset();
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('renders a friendly fallback when a child throws', () => {
    render(
      <ErrorBoundary authStore={authStore}>
        <ThrowingChild error={new Error('render failed')} />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('heading', { name: /something went wrong/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /reload app/i })).toBeInTheDocument();
    expect(screen.getByText('If you write to us (info@parkio.dev), add this code.')).toBeInTheDocument();
    expect(reportFrontendError).toHaveBeenCalled();
  });

  it('keeps the upper-cased brand out of Turkish case rules (WX-14: not "PARKİO")', () => {
    render(
      <ErrorBoundary authStore={authStore}>
        <ThrowingChild error={new Error('render failed')} />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Parkio')).toHaveAttribute('lang', 'en');
  });

  it('reload button calls window.location.reload', async () => {
    const location = mockLocation();

    render(
      <ErrorBoundary authStore={authStore}>
        <ThrowingChild error={new Error('render failed')} />
      </ErrorBoundary>,
    );

    await userEvent.click(screen.getByRole('button', { name: /reload app/i }));

    expect(location.reload).toHaveBeenCalledTimes(1);
    location.restore();
  });

  it('attempts one reload for a lazy chunk load failure', async () => {
    const location = mockLocation();

    render(
      <ErrorBoundary authStore={authStore}>
        <ThrowingChild error={new Error('Failed to fetch dynamically imported module')} />
      </ErrorBoundary>,
    );

    await waitFor(() => expect(location.reload).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(__privateErrorBoundary.CHUNK_RELOAD_KEY)).not.toBeNull();
    location.restore();
  });

  it('shows fallback on a second chunk failure instead of reloading forever', () => {
    const location = mockLocation();
    sessionStorage.setItem(__privateErrorBoundary.CHUNK_RELOAD_KEY, String(Date.now()));

    render(
      <ErrorBoundary authStore={authStore}>
        <ThrowingChild error={new Error('Importing a module script failed.')} />
      </ErrorBoundary>,
    );

    expect(location.reload).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: /something went wrong/i })).toBeInTheDocument();
    location.restore();
  });

  // After the automatic reload the app mounts healthy first, and the missing chunk fails after that.
  it('does not reload again for a chunk that fails after a healthy mount', () => {
    const location = mockLocation();
    sessionStorage.setItem(__privateErrorBoundary.CHUNK_RELOAD_KEY, String(Date.now()));
    const view = render(
      <ErrorBoundary authStore={authStore}>
        <div>Healthy app</div>
      </ErrorBoundary>,
    );
    expect(screen.getByText('Healthy app')).toBeInTheDocument();

    view.rerender(
      <ErrorBoundary authStore={authStore}>
        <ThrowingChild error={new Error('Failed to fetch dynamically imported module')} />
      </ErrorBoundary>,
    );

    expect(location.reload).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: /something went wrong/i })).toBeInTheDocument();
    location.restore();
  });

  it('reloads again for a chunk failure long after the last automatic reload', async () => {
    const location = mockLocation();
    sessionStorage.setItem(
      __privateErrorBoundary.CHUNK_RELOAD_KEY,
      String(Date.now() - 60 * 60_000),
    );

    render(
      <ErrorBoundary authStore={authStore}>
        <ThrowingChild error={new Error('Failed to fetch dynamically imported module')} />
      </ErrorBoundary>,
    );

    await waitFor(() => expect(location.reload).toHaveBeenCalledTimes(1));
    location.restore();
  });

  it.each([
    'error loading dynamically imported module: https://app.test/assets/Page-1.js',
    'Unable to preload CSS for /assets/Page-1.css',
  ])('reloads for the chunk failure "%s"', async (message) => {
    const location = mockLocation();

    render(
      <ErrorBoundary authStore={authStore}>
        <ThrowingChild error={new TypeError(message)} />
      </ErrorBoundary>,
    );

    await waitFor(() => expect(location.reload).toHaveBeenCalledTimes(1));
    location.restore();
  });

  it('shows the fallback without reloading when session storage is blocked', () => {
    const location = mockLocation();
    const blocked = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    const spies = (['getItem', 'setItem', 'removeItem'] as const).map((method) =>
      vi.spyOn(Storage.prototype, method).mockImplementation(blocked),
    );
    const view = render(
      <ErrorBoundary authStore={authStore}>
        <div>Healthy app</div>
      </ErrorBoundary>,
    );
    expect(screen.getByText('Healthy app')).toBeInTheDocument();

    view.rerender(
      <ErrorBoundary authStore={authStore}>
        <ThrowingChild error={new Error('Failed to fetch dynamically imported module')} />
      </ErrorBoundary>,
    );

    expect(location.reload).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: /something went wrong/i })).toBeInTheDocument();
    spies.forEach((spy) => spy.mockRestore());
    location.restore();
  });

  // A page served over plain HTTP from a LAN address has no crypto.randomUUID.
  it('renders the fallback with a diagnostic id where crypto.randomUUID is unavailable', () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });

    render(
      <ErrorBoundary authStore={authStore}>
        <ThrowingChild error={new Error('render failed')} />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('heading', { name: /something went wrong/i })).toBeInTheDocument();
    expect(screen.getByText('If you write to us (info@parkio.dev), add this code.')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
