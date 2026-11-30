import { act, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClientProvider, focusManager, type QueryClient } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { AppNotification } from '@parkio/types';
import { AppTabBar } from '@/components/navigation/AppTabBar';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { createMobileQueryClient } from '@/providers/query-client';
import { notificationsApi, usersApi } from '@/services/api';
import { addNotificationReceivedListener, setAppIconBadgeCount } from '@/services/pushNotifications';
import { useAuthStore, type AuthStatus } from '@/state/authStore';
import { ThemeProvider } from '@/theme/ThemeProvider';
import ProfileScreen from '../../../../app/(main)/(tabs)/profile';
import { useAppIconUnreadBadge } from '../unreadNotifications';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  notificationsApi: { getMyNotifications: jest.fn() },
  usersApi: { getMyProfile: jest.fn(), getMyStats: jest.fn() },
}));

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
let mockOnReceived: (() => void) | null = null;
jest.mock('@/services/pushNotifications', () => ({
  unregisterPushToken: jest.fn(async () => undefined),
  setAppIconBadgeCount: jest.fn(async () => undefined),
  addNotificationReceivedListener: jest.fn((onReceived: () => void) => {
    mockOnReceived = onReceived;
    return () => {
      mockOnReceived = null;
    };
  }),
}));

function notification(id: string, status: AppNotification['status']): AppNotification {
  return {
    id,
    type: 'SYSTEM',
    channel: 'PUSH',
    title: 'Parkio',
    body: 'Parkio',
    metadata: {},
    status,
    createdAt: '2026-11-30T09:00:00Z',
    readAt: status === 'READ' ? '2026-11-30T09:30:00Z' : null,
  };
}

/** `unread` unread notifications and one read one. */
function inbox(unread: number): AppNotification[] {
  return [
    ...Array.from({ length: unread }, (_, index) => notification(`n-${index}`, 'SENT')),
    notification('n-read', 'READ'),
  ];
}

let client: QueryClient;

/** The app's own query client: its 15-second stale time is what a return to the app must beat. */
function renderWithClient(ui: ReactElement) {
  client = createMobileQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 393, height: 852 },
        insets: { top: 47, left: 0, right: 0, bottom: 34 },
      }}
    >
      <ThemeProvider>
        <LocaleProvider>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </LocaleProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
  return render(ui, { wrapper });
}

const tabState = {
  index: 0,
  routes: ['map', 'my-spots', 'leaderboard', 'profile'].map((name) => ({ key: `${name}-key`, name })),
};

function renderTabBar() {
  return renderWithClient(
    <AppTabBar
      state={tabState}
      navigation={{ emit: () => ({ defaultPrevented: false }), navigate: jest.fn() }}
      onSharePress={jest.fn()}
    />,
  );
}

function BadgeSync({ status }: { status: AuthStatus }) {
  useAppIconUnreadBadge(status);
  return null;
}

/** #686: mobile shows the unread notification count, and keeps it fresh. */
describe('unread notification count', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useAuthStore.getState().setSession({
      id: 'user-a',
      email: 'a@parkio.dev',
      roles: ['USER'],
      status: 'ACTIVE',
      emailVerified: true,
    } as never);
    (usersApi.getMyProfile as jest.Mock).mockResolvedValue({ id: 'user-a', displayName: 'Ayşe' });
    (usersApi.getMyStats as jest.Mock).mockResolvedValue({ trustScore: 90, totalPoints: 10, currentLevel: 1 });
  });

  afterEach(() => {
    client.clear();
    act(() => focusManager.setFocused(undefined));
    act(() => useAuthStore.getState().clearSession());
  });

  it('shows the count on the Profile tab', async () => {
    (notificationsApi.getMyNotifications as jest.Mock).mockResolvedValue(inbox(2));
    renderTabBar();

    expect(await screen.findByLabelText('Profil, 2 okunmamış bildirim')).toBeTruthy();
    expect(screen.getByTestId('unread-count-badge')).toHaveTextContent('2');
    expect(screen.getByLabelText('Harita')).toBeTruthy();
  });

  it('shows nothing when every notification is read', async () => {
    (notificationsApi.getMyNotifications as jest.Mock).mockResolvedValue(inbox(0));
    renderTabBar();

    await waitFor(() => expect(notificationsApi.getMyNotifications).toHaveBeenCalled());
    expect(await screen.findByLabelText('Profil')).toBeTruthy();
    expect(screen.queryByTestId('unread-count-badge')).toBeNull();
  });

  it('keeps a large count short on the pill and exact for a screen reader', async () => {
    (notificationsApi.getMyNotifications as jest.Mock).mockResolvedValue(inbox(120));
    renderTabBar();

    expect(await screen.findByLabelText('Profil, 120 okunmamış bildirim')).toBeTruthy();
    expect(screen.getByTestId('unread-count-badge')).toHaveTextContent('99+');
  });

  it('shows the count on the Profile notifications row', async () => {
    (notificationsApi.getMyNotifications as jest.Mock).mockResolvedValue(inbox(3));
    renderWithClient(<ProfileScreen />);

    expect(await screen.findByLabelText('Bildirimler, 3 okunmamış bildirim')).toBeTruthy();
  });

  it('fetches the count again when the app comes back to the foreground', async () => {
    (notificationsApi.getMyNotifications as jest.Mock).mockResolvedValue(inbox(1));
    renderTabBar();
    expect(await screen.findByLabelText('Profil, 1 okunmamış bildirim')).toBeTruthy();

    // A notification arrived while the app was in the background, within the stale time.
    (notificationsApi.getMyNotifications as jest.Mock).mockResolvedValue(inbox(2));
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));

    expect(await screen.findByLabelText('Profil, 2 okunmamış bildirim')).toBeTruthy();
    expect(notificationsApi.getMyNotifications).toHaveBeenCalledTimes(2);
  });

  it('keeps the app icon on the count, refreshes it when a notification arrives in the app, and clears it on sign-out', async () => {
    (notificationsApi.getMyNotifications as jest.Mock).mockResolvedValue(inbox(2));
    const view = renderWithClient(<BadgeSync status="authenticated" />);
    await waitFor(() => expect(setAppIconBadgeCount).toHaveBeenLastCalledWith(2));
    expect(addNotificationReceivedListener).toHaveBeenCalledTimes(1);

    (notificationsApi.getMyNotifications as jest.Mock).mockResolvedValue(inbox(3));
    act(() => mockOnReceived?.());
    await waitFor(() => expect(setAppIconBadgeCount).toHaveBeenLastCalledWith(3));

    act(() => useAuthStore.getState().clearSession());
    view.rerender(<BadgeSync status="anonymous" />);
    await waitFor(() => expect(setAppIconBadgeCount).toHaveBeenLastCalledWith(0));
    expect(mockOnReceived).toBeNull();
  });
});
