import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetSessionHint, writeSessionHint } from '@/auth/sessionHint';
import { createAppRouter } from './create-app-router';

/**
 * WX-29: the page module that the first load of a page starts to download next to the session
 * restore. A protected page is shown only to a signed-in visitor; any other visitor is sent on to
 * the sign-in page, so the module of a protected page would be downloaded for nothing.
 *
 * A module counts its first load only, so each test opens another page.
 */
const loads = vi.hoisted(() => ({
  map: 0,
  profile: 0,
  adminShell: 0,
  adminUsers: 0,
  leaderboard: 0,
  explore: 0,
}));

vi.mock('@/pages/MapPage', () => {
  loads.map += 1;
  return { MapPage: () => null };
});
vi.mock('@/pages/ProfilePage', () => {
  loads.profile += 1;
  return { ProfilePage: () => null };
});
vi.mock('@/pages/admin/AdminShell', () => {
  loads.adminShell += 1;
  return { AdminShell: () => null };
});
vi.mock('@/pages/admin/AdminUsersPage', () => {
  loads.adminUsers += 1;
  return { AdminUsersPage: () => null };
});
vi.mock('@/pages/LeaderboardPage', () => {
  loads.leaderboard += 1;
  return { LeaderboardPage: () => null };
});
vi.mock('@/pages/PublicExplorePage', () => {
  loads.explore += 1;
  return { PublicExplorePage: () => null };
});

async function openPage(path: string, hint: 'session' | 'none' | null) {
  window.history.replaceState(null, '', path);
  if (hint) writeSessionHint(hint);
  else forgetSessionHint();
  const router = createAppRouter();
  await vi.dynamicImportSettled();
  router.dispose();
}

describe('the page module loaded with the session restore', () => {
  afterEach(() => {
    forgetSessionHint();
    window.history.replaceState(null, '', '/');
  });

  it('is not a protected page for a browser that holds no session', async () => {
    await openPage('/map', 'none');
    expect(loads.map).toBe(0);
  });

  it('is neither an administration page nor its shell for a browser that holds no session', async () => {
    await openPage('/admin/users', 'none');
    expect(loads).toMatchObject({ adminShell: 0, adminUsers: 0 });
  });

  // The router matches without regard to case and with each part decoded, and so does this choice.
  it.each(['/Map', '/m%61p', '/Admin/users'])(
    'is not a protected page at %s, which the router shows as one, for a browser that holds no session',
    async (path) => {
      await openPage(path, 'none');
      expect(loads).toMatchObject({ map: 0, adminShell: 0, adminUsers: 0 });
    },
  );

  it('is not a protected page while the browser has never said whether it holds one', async () => {
    // A first visit, or storage that was cleared or is blocked.
    await openPage('/profile', null);
    expect(loads.profile).toBe(0);
  });

  it('is the protected page for a browser that holds a session', async () => {
    await openPage('/leaderboard', 'session');
    expect(loads.leaderboard).toBe(1);
  });

  it('is a public page, whatever the browser holds', async () => {
    await openPage('/explore', null);
    expect(loads.explore).toBe(1);
  });
});
