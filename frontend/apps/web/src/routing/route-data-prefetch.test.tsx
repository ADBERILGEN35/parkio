import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { AppRuntimeContext } from '@/app/AppRuntimeContext';
import type { ParkioSdk } from '@/app/sdk';
import { meKeys, notificationsKeys, parkingKeys } from '@/data/keys';
import { createWebQueryClient } from '@/providers/query-client';
import { createAppRouter } from './create-app-router';
import { prefetchRouteData, setRouteDataContext } from './route-data-prefetch';
import { ROUTE_COMPONENT_KEYS } from './route-manifest';
import { RuntimeRouteRoot } from './RuntimeRouteRoot';

vi.mock('@/components/RouteAccessibility', () => ({ RouteAccessibility: () => null }));
// The pages' own modules are not what this file is about; their loads stay out of the way.
vi.mock('@/pages/ProfilePage', () => ({ ProfilePage: () => null }));
vi.mock('@/pages/NotificationsPage', () => ({ NotificationsPage: () => null }));
vi.mock('@/pages/MySpotsPage', () => ({ MySpotsPage: () => null }));
vi.mock('@/pages/LeaderboardPage', () => ({ LeaderboardPage: () => null }));

function fakeSdk() {
  const pending = () => new Promise<never>(() => undefined);
  return {
    usersApi: { getMyProfile: vi.fn(pending), getMyStats: vi.fn(pending) },
    notificationsApi: { getMyNotifications: vi.fn(pending) },
    parkingApi: { getMySpots: vi.fn(pending) },
  };
}

let restore: (() => void) | undefined;

afterEach(() => {
  restore?.();
  restore = undefined;
});

function signedIn(signedInNow: boolean) {
  const sdk = fakeSdk();
  const queryClient = new QueryClient();
  restore = setRouteDataContext({ queryClient, sdk: sdk as unknown as ParkioSdk, signedIn: () => signedInNow });
  return { sdk, queryClient };
}

function pressLink(href: string, init: MouseEventInit = {}) {
  const link = document.body.appendChild(document.createElement('a'));
  link.href = href;
  link.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, ...init }));
  link.remove();
}

describe('page data on the visitor’s intent (E2E-WE-04)', () => {
  it('starts the profile’s queries when a link to it is pressed', async () => {
    const { sdk, queryClient } = signedIn(true);
    const router = createAppRouter();
    try {
      pressLink('/profile');
      await vi.dynamicImportSettled();

      expect(sdk.usersApi.getMyProfile).toHaveBeenCalledTimes(1);
      expect(sdk.usersApi.getMyStats).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryState(meKeys.profile())?.fetchStatus).toBe('fetching');
      expect(queryClient.getQueryState(meKeys.stats())?.fetchStatus).toBe('fetching');
    } finally {
      router.dispose();
    }
  });

  it('starts the notifications and the own places as their pages ask for them', async () => {
    const { sdk, queryClient } = signedIn(true);

    prefetchRouteData(ROUTE_COMPONENT_KEYS.NOTIFICATIONS_PAGE);
    prefetchRouteData(ROUTE_COMPONENT_KEYS.MY_SPOTS_PAGE);
    await vi.dynamicImportSettled();

    expect(sdk.notificationsApi.getMyNotifications).toHaveBeenCalledTimes(1);
    expect(sdk.parkingApi.getMySpots).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(notificationsKeys.all)?.fetchStatus).toBe('fetching');
    expect(queryClient.getQueryState(parkingKeys.mySpots())?.fetchStatus).toBe('fetching');
  });

  it('asks once while the data is fresh, however often the link is pressed', async () => {
    const sdk = fakeSdk();
    sdk.usersApi.getMyProfile.mockResolvedValue({ id: 'user-1' } as never);
    sdk.usersApi.getMyStats.mockResolvedValue({ points: 1 } as never);
    // The app's own client, with its stale time.
    restore = setRouteDataContext({
      queryClient: createWebQueryClient(),
      sdk: sdk as unknown as ParkioSdk,
      signedIn: () => true,
    });

    prefetchRouteData(ROUTE_COMPONENT_KEYS.PROFILE_PAGE);
    prefetchRouteData(ROUTE_COMPONENT_KEYS.PROFILE_PAGE);
    await vi.dynamicImportSettled();
    await vi.waitFor(() => expect(sdk.usersApi.getMyStats).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    prefetchRouteData(ROUTE_COMPONENT_KEYS.PROFILE_PAGE);
    await vi.dynamicImportSettled();

    expect(sdk.usersApi.getMyProfile).toHaveBeenCalledTimes(1);
    expect(sdk.usersApi.getMyStats).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing when the session ends or the app stops while the query options load', async () => {
    let session = true;
    const sdk = fakeSdk();
    restore = setRouteDataContext({ queryClient: new QueryClient(), sdk: sdk as unknown as ParkioSdk, signedIn: () => session });

    prefetchRouteData(ROUTE_COMPONENT_KEYS.MY_SPOTS_PAGE);
    session = false;
    await vi.dynamicImportSettled();
    session = true;
    prefetchRouteData(ROUTE_COMPONENT_KEYS.NOTIFICATIONS_PAGE);
    restore?.();
    restore = undefined;
    await vi.dynamicImportSettled();

    expect(sdk.parkingApi.getMySpots).not.toHaveBeenCalled();
    expect(sdk.notificationsApi.getMyNotifications).not.toHaveBeenCalled();
  });

  it.each<[string, MouseEventInit, string?]>([
    ['the middle button', { button: 1 }],
    ['the right button', { button: 2 }],
    ['Ctrl', { ctrlKey: true }],
    ['Cmd', { metaKey: true }],
    ['Shift', { shiftKey: true }],
    ['Alt', { altKey: true }],
    ['a link that opens another tab', {}, '_blank'],
  ])('asks for no data on a press with %s', async (_, init, target) => {
    const { sdk } = signedIn(true);
    const router = createAppRouter();
    const link = document.body.appendChild(document.createElement('a'));
    link.href = '/profile';
    if (target) link.target = target;
    try {
      link.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, ...init }));
      await vi.dynamicImportSettled();

      expect(sdk.usersApi.getMyProfile).not.toHaveBeenCalled();
    } finally {
      link.remove();
      router.dispose();
    }
  });

  it('asks for no data on the focus that such a press gives the link, while the link keeps it', async () => {
    const { sdk } = signedIn(true);
    const router = createAppRouter();
    const link = document.body.appendChild(document.createElement('a'));
    link.href = '/profile';
    const other = document.body.appendChild(document.createElement('button'));
    try {
      // Chromium and Firefox focus a pressed link: the focus belongs to the Ctrl press, and so does
      // the focus the link gets again when the visitor comes back to this tab.
      link.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: true }));
      await new Promise((done) => setTimeout(done, 0));
      link.focus();
      link.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      await vi.dynamicImportSettled();
      expect(sdk.usersApi.getMyProfile).not.toHaveBeenCalled();

      // Once the focus has been elsewhere, focusing the link is a new intent.
      other.focus();
      link.focus();
      await vi.dynamicImportSettled();
      expect(sdk.usersApi.getMyProfile).toHaveBeenCalledTimes(1);
    } finally {
      link.remove();
      other.remove();
      router.dispose();
    }
  });

  it('asks for data again on a focus after a later press elsewhere', async () => {
    const { sdk } = signedIn(true);
    const router = createAppRouter();
    const link = document.body.appendChild(document.createElement('a'));
    link.href = '/profile';
    try {
      link.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: true }));
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      link.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      await vi.dynamicImportSettled();

      expect(sdk.usersApi.getMyProfile).toHaveBeenCalledTimes(1);
    } finally {
      link.remove();
      router.dispose();
    }
  });

  it('asks for no data on a link to the page already open', async () => {
    const { sdk } = signedIn(true);
    const router = createAppRouter();
    try {
      window.history.pushState({}, '', '/notifications');
      pressLink('/notifications');
      await vi.dynamicImportSettled();

      expect(sdk.notificationsApi.getMyNotifications).not.toHaveBeenCalled();
    } finally {
      window.history.pushState({}, '', '/');
      router.dispose();
    }
  });

  it('asks for nothing for a visitor without a session, for a page without listed data, or before the app runs', async () => {
    const { sdk } = signedIn(false);
    prefetchRouteData(ROUTE_COMPONENT_KEYS.PROFILE_PAGE);
    restore?.();
    restore = undefined;
    prefetchRouteData(ROUTE_COMPONENT_KEYS.NOTIFICATIONS_PAGE);
    const other = signedIn(true);
    prefetchRouteData(ROUTE_COMPONENT_KEYS.LEADERBOARD_PAGE);
    await vi.dynamicImportSettled();

    expect(sdk.usersApi.getMyProfile).not.toHaveBeenCalled();
    expect(sdk.notificationsApi.getMyNotifications).not.toHaveBeenCalled();
    expect(Object.values(other.sdk).flatMap((api) => Object.values(api)).every((call) => call.mock.calls.length === 0)).toBe(
      true,
    );
  });

  it('takes the query client, the SDK and the session from the running app, until it stops', async () => {
    const sdk = fakeSdk();
    const queryClient = new QueryClient();
    let lifecycle = 'anonymous';
    const runtime = {
      sdk,
      queryClient,
      authStore: { getState: () => ({ lifecycle }) },
    } as unknown as WebAppRuntime;
    const view = render(
      <AppRuntimeContext.Provider value={runtime}>
        <RuntimeRouteRoot />
      </AppRuntimeContext.Provider>,
    );

    prefetchRouteData(ROUTE_COMPONENT_KEYS.PROFILE_PAGE);
    lifecycle = 'authenticated';
    prefetchRouteData(ROUTE_COMPONENT_KEYS.PROFILE_PAGE);
    await vi.dynamicImportSettled();
    expect(sdk.usersApi.getMyProfile).toHaveBeenCalledTimes(1);

    view.unmount();
    queryClient.clear();
    prefetchRouteData(ROUTE_COMPONENT_KEYS.PROFILE_PAGE);
    await vi.dynamicImportSettled();
    expect(sdk.usersApi.getMyProfile).toHaveBeenCalledTimes(1);
  });

  it('adds no query option module to the start-up files: it loads them with import()', () => {
    const source = readFileSync(resolve(__dirname, 'route-data-prefetch.ts'), 'utf8');

    expect(source).not.toMatch(/^import\b(?!\s+type\b)[^;]*['"]@\/data\//m);
    expect(source).toMatch(/import\('@\/data\/query-options\/me'\)/);
  });
});
