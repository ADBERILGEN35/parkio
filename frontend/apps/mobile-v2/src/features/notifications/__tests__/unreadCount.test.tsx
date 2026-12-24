import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClientProvider, focusManager, type QueryClient } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NetworkError, ParkioApiError } from '@parkio/api-client';
import type { AppNotification } from '@parkio/types';
import { AppTabBar } from '@/components/navigation/AppTabBar';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { createMobileQueryClient } from '@/providers/query-client';
import { notificationsApi, usersApi } from '@/services/api';
import { addNotificationReceivedListener, setAppIconBadgeCount } from '@/services/pushNotifications';
import { useAuthStore, type AuthStatus } from '@/state/authStore';
import { ThemeProvider } from '@/theme/ThemeProvider';
import NotificationsScreen from '../../../../app/(main)/notifications';
import ProfileScreen from '../../../../app/(main)/(tabs)/profile';
import { useAppIconUnreadBadge } from '../unreadNotifications';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  useFocusEffect: jest.fn(),
}));

jest.mock('@/services/api', () => ({
  notificationsApi: {
    getMyNotifications: jest.fn(),
    getMyUnreadCount: jest.fn(),
    markRead: jest.fn(),
    markAllRead: jest.fn(),
  },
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

const getMyUnreadCount = notificationsApi.getMyUnreadCount as jest.Mock;
const getMyNotifications = notificationsApi.getMyNotifications as jest.Mock;
const markRead = notificationsApi.markRead as jest.Mock;
const markAllRead = notificationsApi.markAllRead as jest.Mock;

function notification(id: string, status: AppNotification['status']): AppNotification {
  return {
    id,
    type: 'SYSTEM',
    channel: 'PUSH',
    title: `Bildirim ${id}`,
    body: 'Parkio',
    metadata: {},
    status,
    createdAt: '2026-11-30T09:00:00Z',
    readAt: status === 'READ' ? '2026-11-30T09:30:00Z' : null,
  };
}

/**
 * The server's notifications, `unread` unread ones, newest first, then `read` read ones: the count
 * is all of them, the list the 50 most recent. The PATCHes mark one, or every unread one, read.
 */
function serve(unread: number, read = 0) {
  return serveNotifications([
    ...Array.from({ length: unread }, (_, index) => notification(`n-${index}`, 'SENT')),
    ...Array.from({ length: read }, (_, index) => notification(`r-${index}`, 'READ')),
  ]);
}

function serveNotifications(notifications: AppNotification[]) {
  const unread = () => notifications.filter((item) => item.status !== 'READ');
  const markItemRead = (item: AppNotification) => {
    item.status = 'READ';
    item.readAt = '2026-11-30T10:00:00Z';
  };
  getMyUnreadCount.mockImplementation(async () => ({ count: unread().length }));
  getMyNotifications.mockImplementation(async () => notifications.slice(0, 50).map((item) => ({ ...item })));
  markRead.mockImplementation(async (id: string) => {
    const target = notifications.find((item) => item.id === id);
    if (!target) throw new Error(`no notification ${id}`);
    markItemRead(target);
    return { ...target };
  });
  markAllRead.mockImplementation(async () => {
    const marked = unread();
    marked.forEach(markItemRead);
    return { markedRead: marked.length };
  });
  return {
    /** A notification that arrives now, newest first. */
    arrive(id: string) {
      notifications.unshift(notification(id, 'SENT'));
    },
  };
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

function TabBar() {
  return (
    <AppTabBar
      state={tabState}
      navigation={{ emit: () => ({ defaultPrevented: false }), navigate: jest.fn() }}
      onSharePress={jest.fn()}
    />
  );
}

/** The tab bar, with the notifications screen open above it or not; the tab bar stays mounted. */
function Harness({ withList }: { withList: boolean }) {
  return (
    <>
      {withList ? <NotificationsScreen /> : null}
      <TabBar />
    </>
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
    serve(2, 1);
    renderWithClient(<TabBar />);

    expect(await screen.findByLabelText('Profil, 2 okunmamış bildirim')).toBeTruthy();
    expect(screen.getByTestId('unread-count-badge')).toHaveTextContent('2');
    expect(screen.getByLabelText('Harita')).toBeTruthy();
  });

  it('shows nothing when every notification is read', async () => {
    serve(0, 1);
    renderWithClient(<TabBar />);

    await waitFor(() => expect(getMyUnreadCount).toHaveBeenCalled());
    expect(await screen.findByLabelText('Profil')).toBeTruthy();
    expect(screen.queryByTestId('unread-count-badge')).toBeNull();
  });

  it('counts past the 50 the list holds: short on the pill, exact for a screen reader', async () => {
    serve(120, 3);
    renderWithClient(<TabBar />);

    expect(await screen.findByLabelText('Profil, 120 okunmamış bildirim')).toBeTruthy();
    expect(screen.getByTestId('unread-count-badge')).toHaveTextContent('99+');
    // The count comes from the server's count alone, not from the list.
    expect(getMyNotifications).not.toHaveBeenCalled();
  });

  it('shows the count on the Profile notifications row', async () => {
    serve(75);
    renderWithClient(<ProfileScreen />);

    expect(await screen.findByLabelText('Bildirimler, 75 okunmamış bildirim')).toBeTruthy();
    expect(screen.getByTestId('unread-count-badge')).toHaveTextContent('75');
  });

  it('fetches the count again when the app comes back to the foreground', async () => {
    const server = serve(1);
    renderWithClient(<TabBar />);
    expect(await screen.findByLabelText('Profil, 1 okunmamış bildirim')).toBeTruthy();

    // A notification arrived while the app was in the background, within the stale time.
    server.arrive('n-background');
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));

    expect(await screen.findByLabelText('Profil, 2 okunmamış bildirim')).toBeTruthy();
    expect(getMyUnreadCount).toHaveBeenCalledTimes(2);
  });

  it('keeps the app icon on the count, refreshes it when a notification arrives in the app, and clears it on sign-out', async () => {
    const server = serve(120);
    const view = renderWithClient(<BadgeSync status="authenticated" />);
    await waitFor(() => expect(setAppIconBadgeCount).toHaveBeenLastCalledWith(120));
    expect(addNotificationReceivedListener).toHaveBeenCalledTimes(1);

    server.arrive('n-foreground');
    act(() => mockOnReceived?.());
    await waitFor(() => expect(setAppIconBadgeCount).toHaveBeenLastCalledWith(121));

    act(() => useAuthStore.getState().clearSession());
    view.rerender(<BadgeSync status="anonymous" />);
    await waitFor(() => expect(setAppIconBadgeCount).toHaveBeenLastCalledWith(0));
    expect(mockOnReceived).toBeNull();
  });

  it('counts again after a notification opened from the list is marked read', async () => {
    serve(2);
    renderWithClient(<Harness withList />);
    expect(await screen.findByLabelText('Profil, 2 okunmamış bildirim')).toBeTruthy();

    fireEvent.press(await screen.findByLabelText('Bildirim n-0. Parkio'));

    expect(await screen.findByLabelText('Profil, 1 okunmamış bildirim')).toBeTruthy();
    expect(markRead).toHaveBeenCalledWith('n-0');
  });

  it('marks every notification read with one request, past the 50 the list holds', async () => {
    serve(120);
    renderWithClient(<Harness withList />);
    expect(await screen.findByLabelText('Bildirim n-0. Parkio')).toBeTruthy();
    expect(await screen.findByLabelText('Profil, 120 okunmamış bildirim')).toBeTruthy();
    const listFetches = getMyNotifications.mock.calls.length;

    fireEvent.press(screen.getByText('Tümünü okundu işaretle'));

    // All 120 on the server, not one PATCH per notification shown: the count reaches zero.
    expect(await screen.findByLabelText('Profil')).toBeTruthy();
    expect(screen.queryByTestId('unread-count-badge')).toBeNull();
    expect(markAllRead).toHaveBeenCalledTimes(1);
    expect(markRead).not.toHaveBeenCalled();
    // The list is fetched again, all read now, and the action goes away.
    await waitFor(() => expect(getMyNotifications.mock.calls.length).toBeGreaterThan(listFetches));
    await waitFor(() => expect(screen.queryByText('Tümünü okundu işaretle')).not.toBeOnTheScreen());
  });

  it('offers mark all read while only notifications older than the list are unread', async () => {
    // The 50 newest are read; 70 older ones are not, so the list shows none of them.
    serveNotifications([
      ...Array.from({ length: 50 }, (_, index) => notification(`r-${index}`, 'READ')),
      ...Array.from({ length: 70 }, (_, index) => notification(`n-${index}`, 'SENT')),
    ]);
    renderWithClient(<Harness withList />);
    expect(await screen.findByLabelText('Bildirim r-0. Parkio')).toBeTruthy();
    expect(await screen.findByLabelText('Profil, 70 okunmamış bildirim')).toBeTruthy();
    // The unread filter says where they are instead of claiming there are none.
    fireEvent.press(screen.getByText('Okunmamış'));
    expect(await screen.findByText(/Okunmamış 70 bildiriminiz bu listedeki son 50/)).toBeTruthy();
    expect(screen.queryByText('Okunmamış bildiriminiz yok.')).toBeNull();

    fireEvent.press(screen.getByText('Tümünü okundu işaretle'));

    expect(await screen.findByLabelText('Profil')).toBeTruthy();
    expect(markAllRead).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText('Tümünü okundu işaretle')).not.toBeOnTheScreen());
  });

  it('says why mark all read failed and keeps the action, as web does (#753)', async () => {
    serve(3);
    markAllRead.mockRejectedValueOnce(new NetworkError());
    renderWithClient(<Harness withList />);
    expect(await screen.findByLabelText('Bildirim n-0. Parkio')).toBeTruthy();

    fireEvent.press(screen.getByText('Tümünü okundu işaretle'));

    expect(
      await screen.findByText(
        'Bildirimleriniz okundu olarak işaretlenemedi. Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Tümünü okundu işaretle')).toBeTruthy();
    expect(screen.getByLabelText('Profil, 3 okunmamış bildirim')).toBeTruthy();

    // The action is still there: pressing it again tries again, and the error goes once it works.
    fireEvent.press(screen.getByText('Tümünü okundu işaretle'));

    expect(await screen.findByLabelText('Profil')).toBeTruthy();
    expect(markAllRead).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(screen.queryByText(/Bildirimleriniz okundu olarak işaretlenemedi/)).not.toBeOnTheScreen(),
    );
  });

  it('gives the trace id of a failed mark all read, as the sign-in errors do (#771)', async () => {
    serve(3);
    markAllRead
      .mockRejectedValueOnce(
        new ParkioApiError(500, {
          code: 'INTERNAL_ERROR',
          message: 'backend message',
          traceId: 'trc_771',
          timestamp: '2026-12-01T09:00:00Z',
        }),
      )
      .mockRejectedValueOnce(new NetworkError());
    renderWithClient(<Harness withList />);
    expect(await screen.findByLabelText('Bildirim n-0. Parkio')).toBeTruthy();

    fireEvent.press(screen.getByText('Tümünü okundu işaretle'));

    expect(
      await screen.findByText(
        'Bildirimleriniz okundu olarak işaretlenemedi. Beklenmeyen bir hata oluştu. Lütfen yeniden deneyin.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Hata kodu: trc_771')).toBeTruthy();
    expect(screen.queryByText(/backend message/)).toBeNull();

    // A failure with no trace id, such as no connection, shows none, and the earlier one does not stay.
    fireEvent.press(screen.getByText('Tümünü okundu işaretle'));

    expect(
      await screen.findByText(
        'Bildirimleriniz okundu olarak işaretlenemedi. Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Hata kodu/)).toBeNull();
  });

  it('brings the count up to date with a list the notifications screen loads', async () => {
    const server = serve(1);
    const view = renderWithClient(<Harness withList={false} />);
    expect(await screen.findByLabelText('Profil, 1 okunmamış bildirim')).toBeTruthy();

    // A notification arrives while the count is still fresh, and the notifications screen opens.
    server.arrive('n-new');
    view.rerender(<Harness withList />);

    expect(await screen.findByLabelText('Bildirim n-new. Parkio')).toBeTruthy();
    expect(await screen.findByLabelText('Profil, 2 okunmamış bildirim')).toBeTruthy();
  });
});
