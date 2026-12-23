import { http, HttpResponse } from 'msw';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParkingSessionResponse } from '@parkio/types';
import type { WebAppRuntime } from '@/app/runtime';
import { AppShell } from '@/components/shell/AppShell';
import { parkingKeys } from '@/data/keys';
import { API_BASE, server } from '@/test/server';
import {
  createTestAppRuntime,
  renderWithProviders as renderWithBaseProviders,
  resetAuth,
  signInAs,
} from '@/test/utils';

/** As in Chromium: after a failed import the same address fails for good, and only a new one is asked for. */
const barFile = vi.hoisted(() => ({
  failedBefore: false,
  error: () => new TypeError('Failed to fetch dynamically imported module: /assets/parking.js'),
}));

vi.mock('@/components/parking/parkingOnDemand', async (importOriginal) => {
  const file = await importOriginal<typeof import('@/components/parking/parkingOnDemand')>();
  return {
    get ActiveParkingBar() {
      if (barFile.failedBefore) throw barFile.error();
      return file.ActiveParkingBar;
    },
  };
});

vi.mock('@/lib/importAgain', async (importOriginal) => {
  const { importAgain } = await importOriginal<typeof import('@/lib/importAgain')>();
  return {
    importAgain: (load: () => Promise<unknown>) =>
      importAgain(
        () => (barFile.failedBefore ? Promise.reject(barFile.error()) : load()),
        () => vi.importActual('@/components/parking/parkingOnDemand'),
      ),
  };
});

let runtime: WebAppRuntime;

/** The nav's unread badge reads the count notification-service keeps, not the notifications list. */
function useNavHandlers(count = 0) {
  const requests = { unreadCount: 0, list: 0 };
  server.use(
    http.get(`${API_BASE}/notifications/me/unread-count`, () => {
      requests.unreadCount += 1;
      return HttpResponse.json({ count });
    }),
    http.get(`${API_BASE}/notifications/me`, () => {
      requests.list += 1;
      return HttpResponse.json([]);
    }),
  );
  return requests;
}

function renderShell(initialEntry = '/map') {
  return renderWithBaseProviders(
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/map" element={<div>Map page stub</div>} />
        <Route path="/upload" element={<div>Upload page stub</div>} />
        <Route path="/notifications" element={<div>Notifications page stub</div>} />
        <Route path="/moderation" element={<div>Moderation dashboard stub</div>} />
        <Route path="/admin/*" element={<div>Admin page stub</div>} />
      </Route>
    </Routes>,
    { initialEntries: [initialEntry], runtime },
  );
}

describe('AppShell parking bar (D-P18)', () => {
  // The first import of the bar takes a while on a busy machine; the tests do not wait for it.
  beforeAll(async () => {
    await import('@/components/parking/parkingOnDemand');
  }, 60_000);

  const parked: ParkingSessionResponse = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    status: 'ACTIVE',
    parkingSource: 'MANUAL',
    startedAt: new Date(Date.now() - 65 * 60_000).toISOString(),
    endedAt: null,
    latitude: 38.42,
    longitude: 27.14,
    estimatedFee: null,
    lastConfirmedAt: null,
    completionType: null,
  };

  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    useNavHandlers();
  });

  it('shows the running time and the way back to the car on another page, from the record already read', async () => {
    // No handler serves /parking/sessions/active: a request of the bar's own would fail the test.
    const { queryClient, router } = renderShell('/upload');
    expect(screen.queryByRole('link', { name: /Show on map/ })).not.toBeInTheDocument();

    act(() => {
      queryClient.setQueryData(parkingKeys.activeSession(), parked);
    });
    const back = await screen.findByRole('link', { name: /^Parked for 1 hr 5 min.*Show on map$/ });
    expect(screen.getByRole('main')).toContainElement(back);

    await userEvent.setup().click(back);
    expect(router.state.location.pathname).toBe('/map');
    // The map has the car's own card.
    expect(screen.queryByRole('link', { name: /Show on map/ })).not.toBeInTheDocument();
  });

  it('is there after a visit of the map on which the first request for its file failed', async () => {
    barFile.failedBefore = true;
    try {
      // The bar's file, once asked for, stays for the tab: this test has modules of its own.
      vi.resetModules();
      const { AppShell: Shell } = await import('@/components/shell/AppShell');
      const utils = await import('@/test/utils');
      await vi.importActual('@/components/parking/parkingOnDemand');
      const ownRuntime = utils.createTestAppRuntime();
      utils.signInAs(ownRuntime, ['USER']);
      const { queryClient } = utils.renderWithProviders(<Shell />, {
        initialEntries: ['/upload'],
        runtime: ownRuntime,
      });
      act(() => {
        queryClient.setQueryData(parkingKeys.activeSession(), parked);
      });
      expect(await screen.findByRole('link', { name: /Show on map/ })).toBeInTheDocument();
    } finally {
      barFile.failedBefore = false;
    }
  }, 60_000);

  it('goes away when the record ends', async () => {
    const { queryClient } = renderShell('/upload');
    act(() => {
      queryClient.setQueryData(parkingKeys.activeSession(), parked);
    });
    await screen.findByRole('link', { name: /Show on map/ });

    act(() => {
      queryClient.setQueryData(parkingKeys.activeSession(), null);
    });
    await waitFor(() => expect(screen.queryByRole('link', { name: /Show on map/ })).not.toBeInTheDocument());
  });
});

describe('AppShell navigation', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
  });

  it('renders persistent desktop navigation with the Parkio brand', () => {
    useNavHandlers();
    renderShell();
    const home = screen.getByRole('link', { name: 'Parkio home' });
    const desktopHeader = home.closest('header');
    expect(desktopHeader).not.toBeNull();
    expect(within(desktopHeader!).getByRole('link', { name: 'Map' })).toBeInTheDocument();
    // The desktop header and the phone bar each name their menu (only one is shown at a time).
    expect(within(desktopHeader!).getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    expect(screen.getAllByRole('navigation', { name: 'Primary' })).toHaveLength(2);
  });

  it('starts with a skip link that moves focus to the page content without a history entry', async () => {
    useNavHandlers();
    const { router } = renderShell();
    const user = userEvent.setup();

    const entry = router.state.location.key;
    await user.tab();
    const skip = screen.getByRole('link', { name: 'Skip to content' });
    expect(skip).toHaveFocus();
    await user.keyboard('{Enter}');

    // The stub page has no heading, so the main region takes focus.
    expect(screen.getByRole('main')).toHaveFocus();
    expect(router.state.location.pathname).toBe('/map');
    expect(router.state.location.hash).toBe('');
    expect(router.state.location.key).toBe(entry);
  });

  it('lets keyboard users reach and scroll the main region even when a page has nothing focusable', () => {
    useNavHandlers();
    renderShell();
    expect(screen.getByRole('main')).toHaveAttribute('tabindex', '0');
  });

  it('preserves PUSH semantics for explicit user navigation', async () => {
    useNavHandlers();
    const { router } = renderShell();
    const user = userEvent.setup();
    const desktopHeader = screen
      .getByRole('link', { name: 'Parkio home' })
      .closest('header');

    expect(desktopHeader).not.toBeNull();
    await user.click(
      within(desktopHeader!).getByRole('link', {
        name: 'Share a spot',
      }),
    );

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/upload'),
    );
    expect(router.state.historyAction).toBe('PUSH');
  });

  it('uses breakpoint-aware shell padding (no desktop-header reserve on mobile base classes)', () => {
    useNavHandlers();
    renderShell();
    const main = document.querySelector('main');
    expect(main).not.toBeNull();
    expect(main!.className).toMatch(/\bpt-desktop-nav\b/);
    expect(main!.className).toMatch(/\bpb-mobile-nav\b/);
    // Legacy pt-16 on main reserved space for a hidden desktop header on mobile.
    expect(main!.className).not.toMatch(/\bpt-16\b/);
    expect(main!.className).not.toMatch(/\bpb-16\b/);
  });

  it('opens the mobile overflow menu and reveals secondary links', async () => {
    useNavHandlers();
    renderShell();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'More' }));

    const morePanel = document.getElementById('mobile-nav-more');
    expect(morePanel).not.toBeNull();
    expect(within(morePanel!).getByRole('link', { name: 'Notifications' })).toBeInTheDocument();
    // Gamification is surfaced as "Impact" (not "Progress") in the nav.
    expect(within(morePanel!).getByRole('link', { name: 'Impact' })).toBeInTheDocument();
    expect(within(morePanel!).queryByRole('link', { name: 'Moderation' })).not.toBeInTheDocument();
  });

  it('shows the unread count past the 50 notifications the list holds, capped at 99+, in both navs', async () => {
    const requests = useNavHandlers(120);
    renderShell();
    const user = userEvent.setup();

    const desktopHeader = screen.getByRole('link', { name: 'Parkio home' }).closest('header');
    expect(desktopHeader).not.toBeNull();
    // "99+" on the pill, as on mobile; the exact count for screen readers, in the link's name.
    expect(await within(desktopHeader!).findByText('99+')).toHaveAttribute('aria-hidden', 'true');
    expect(within(desktopHeader!).getByText('120')).toHaveClass('sr-only');
    expect(within(desktopHeader!).getByRole('link', { name: 'Notifications 120' })).toBeInTheDocument();
    // The count alone: the shell no longer fetches the notifications list for its badge.
    expect(requests).toEqual({ unreadCount: 1, list: 0 });

    await user.click(screen.getByRole('button', { name: 'More (unread notifications)' }));
    const morePanel = document.getElementById('mobile-nav-more');
    expect(morePanel).not.toBeNull();
    expect(await within(morePanel!).findByText('99+')).toBeInTheDocument();
    expect(within(morePanel!).getByText('120')).toHaveClass('sr-only');
  });

  it('puts "More" after its trigger, moves focus into it, and closes it on Escape with focus back on the trigger', async () => {
    useNavHandlers();
    renderShell();
    const user = userEvent.setup();
    const trigger = screen.getByRole('button', { name: 'More' });

    await user.click(trigger);

    const morePanel = document.getElementById('mobile-nav-more');
    expect(morePanel).not.toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('navigation', { name: 'More' })).toContainElement(morePanel);
    const [firstItem] = within(morePanel!).getAllByRole('link');
    await waitFor(() => expect(firstItem).toHaveFocus());
    // Reading and keyboard order: the trigger, then the menu.
    await user.tab({ shift: true });
    expect(trigger).toHaveFocus();
    await user.tab();
    expect(firstItem).toHaveFocus();

    await user.keyboard('{Escape}');

    await waitFor(() => expect(document.getElementById('mobile-nav-more')).toBeNull());
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps "More" open while focus moves within the bar and the menu, and closes it when focus leaves them', async () => {
    useNavHandlers();
    renderShell();
    const user = userEvent.setup();
    const trigger = screen.getByRole('button', { name: 'More' });
    const bar = screen
      .getAllByRole('navigation', { name: 'Primary' })
      .find((nav) => nav.closest('header') === null)!;

    await user.click(trigger);
    const [firstItem] = within(document.getElementById('mobile-nav-more')!).getAllByRole('link');
    await waitFor(() => expect(firstItem).toHaveFocus());

    // Backwards: the menu, the trigger, then each tab of the bar.
    await user.tab({ shift: true });
    expect(trigger).toHaveFocus();
    const tabs = within(bar).getAllByRole('link');
    for (const tab of [...tabs].reverse()) {
      await user.tab({ shift: true });
      expect(tab).toHaveFocus();
      expect(document.getElementById('mobile-nav-more')).not.toBeNull();
    }

    // Out of the first tab, into the page behind the menu.
    await user.tab({ shift: true });
    expect(bar).not.toContainElement(document.activeElement as HTMLElement);
    await waitFor(() => expect(document.getElementById('mobile-nav-more')).toBeNull());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes "More" on browser Back without leaving the page under it', async () => {
    useNavHandlers();
    const { router } = renderShell();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(document.getElementById('mobile-nav-more')).not.toBeNull();

    await act(() => router.navigate(-1));

    await waitFor(() => expect(document.getElementById('mobile-nav-more')).toBeNull());
    expect(router.state.location.pathname).toBe('/map');
    expect(screen.getByText('Map page stub')).toBeInTheDocument();
  });

  it('closes "More" when an item is chosen, and Back from that page does not reopen it', async () => {
    useNavHandlers();
    const { router } = renderShell();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(
      within(document.getElementById('mobile-nav-more')!).getByRole('link', { name: 'Notifications' }),
    );

    await waitFor(() => expect(router.state.location.pathname).toBe('/notifications'));
    expect(document.getElementById('mobile-nav-more')).toBeNull();

    await act(() => router.navigate(-1));

    await waitFor(() => expect(router.state.location.pathname).toBe('/map'));
    expect(document.getElementById('mobile-nav-more')).toBeNull();
  });

  it('closes "More" when a tab of the bar is chosen, and Back from that page shows the previous one with the menu closed', async () => {
    useNavHandlers();
    const { router } = renderShell();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(document.getElementById('mobile-nav-more')).not.toBeNull();
    const bar = screen
      .getAllByRole('navigation', { name: 'Primary' })
      .find((nav) => nav.closest('header') === null)!;
    // A tap that does not move focus, as in Safari: only the tab's own navigation can close the menu.
    fireEvent.click(within(bar).getByRole('link', { name: 'Share' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/upload'));
    expect(screen.getByText('Upload page stub')).toBeInTheDocument();
    expect(document.getElementById('mobile-nav-more')).toBeNull();

    await act(() => router.navigate(-1));

    await waitFor(() => expect(router.state.location.pathname).toBe('/map'));
    expect(document.getElementById('mobile-nav-more')).toBeNull();
  });

  it('marks "More" when the notifications inside it are unread, from the same count request', async () => {
    const requests = useNavHandlers(3);
    renderShell();

    const trigger = await screen.findByRole('button', { name: 'More (unread notifications)' });
    expect(within(trigger).getByTestId('more-unread-dot')).toHaveAttribute('aria-hidden', 'true');
    expect(requests).toEqual({ unreadCount: 1, list: 0 });
  });

  it('shows privileged links in the mobile overflow menu for moderators', async () => {
    useNavHandlers();
    resetAuth(runtime);
    signInAs(runtime, ['MODERATOR']);
    renderShell();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'More' }));

    const morePanel = document.getElementById('mobile-nav-more');
    expect(morePanel).not.toBeNull();
    expect(within(morePanel!).getByRole('link', { name: 'Moderation' })).toBeInTheDocument();
    expect(within(morePanel!).queryByRole('link', { name: 'Analytics' })).not.toBeInTheDocument();
  });

  it('shows moderation and admin in the mobile overflow menu for admins', async () => {
    useNavHandlers();
    resetAuth(runtime);
    signInAs(runtime, ['ADMIN']);
    renderShell();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'More' }));

    const morePanel = document.getElementById('mobile-nav-more');
    expect(morePanel).not.toBeNull();
    expect(within(morePanel!).getByRole('link', { name: 'Moderation' })).toBeInTheDocument();
    expect(within(morePanel!).getByRole('link', { name: 'Admin' })).toBeInTheDocument();
  });

  it('shows admin in desktop navigation for admins only', () => {
    useNavHandlers();
    resetAuth(runtime);
    signInAs(runtime, ['ADMIN']);
    renderShell();

    const home = screen.getByRole('link', { name: 'Parkio home' });
    const desktopHeader = home.closest('header');
    expect(desktopHeader).not.toBeNull();
    expect(within(desktopHeader!).getByRole('link', { name: 'Admin' })).toBeInTheDocument();
  });

  it.each([
    ['/admin', 'Admin'],
    ['/admin/users/42', 'Admin'],
    ['/admin/moderation', 'Moderation'],
  ])('marks one staff link as the current page at %s', (path, current) => {
    useNavHandlers();
    resetAuth(runtime);
    signInAs(runtime, ['ADMIN']);
    renderShell(path);

    const desktopHeader = screen.getByRole('link', { name: 'Parkio home' }).closest('header')!;
    const marked = ['Admin', 'Moderation'].filter((name) => {
      const link = within(desktopHeader).getByRole('link', { name });
      const announced = link.getAttribute('aria-current') === 'page';
      expect(link.className.includes('font-bold')).toBe(announced);
      return announced;
    });
    expect(marked).toEqual([current]);
  });

  it('hides analytics in desktop navigation for moderators', () => {
    useNavHandlers();
    resetAuth(runtime);
    signInAs(runtime, ['MODERATOR']);
    renderShell();

    const home = screen.getByRole('link', { name: 'Parkio home' });
    const desktopHeader = home.closest('header');
    expect(desktopHeader).not.toBeNull();
    expect(within(desktopHeader!).getByRole('link', { name: 'Moderation' })).toBeInTheDocument();
    expect(within(desktopHeader!).queryByRole('link', { name: 'Analytics' })).not.toBeInTheDocument();
  });
});
