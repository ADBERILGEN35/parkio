import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The page file of the address that was opened, and what the start-up did about page files. */
const page = vi.hoisted(() => ({ asked: [] as string[], arrives: () => {}, later: 0 }));

vi.mock('./App', () => ({ App: () => <h1>Parkio</h1> }));
vi.mock('./app/runtime', () => ({
  createWebAppRuntime: () => ({ authStore: { getState: () => ({ isAuthenticated: false }) } }),
  firstPageLoaded: (pathname: string) => {
    page.asked.push(pathname);
    return new Promise<void>((resolve) => (page.arrives = resolve));
  },
  loadAuthPagesLater: () => {
    page.later += 1;
  },
}));

describe('the first render', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/');
  });

  it('waits for the page file of the address, and only then the other sign-in pages are due', async () => {
    window.history.replaceState(null, '', '/verify-email?token=synthetic');
    document.body.innerHTML = '<div id="root"></div>';
    await import('./main');
    await vi.waitFor(() => expect(page.asked).toEqual(['/verify-email']));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.getElementById('root')).toBeEmptyDOMElement();
    expect(page.later).toBe(0);

    await act(async () => page.arrives());

    expect(await screen.findByRole('heading', { name: 'Parkio' })).toBeInTheDocument();
    expect(page.later).toBe(1);
  });
});
