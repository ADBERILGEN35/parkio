import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { AccessibilityInfo } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ForbiddenError, type NotificationListOptions } from '@parkio/api-client';
import type { AppNotification } from '@parkio/types';
import { AppTabBar } from '@/components/navigation/AppTabBar';
import { notificationsKeys } from '@/data/keys';
import type { NotificationPages } from '@/data/query-options/notifications';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { createMobileQueryClient } from '@/providers/query-client';
import { notificationsApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { ThemeProvider } from '@/theme/ThemeProvider';
import NotificationsScreen from '../../../../app/(main)/notifications';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  notificationsApi: {
    getMyNotifications: jest.fn(),
    getMyUnreadCount: jest.fn(),
    markRead: jest.fn(),
    markAllRead: jest.fn(),
  },
}));

jest.mock('@/services/pushNotifications', () => ({
  unregisterPushToken: jest.fn(async () => undefined),
  setAppIconBadgeCount: jest.fn(async () => undefined),
  addNotificationReceivedListener: jest.fn(() => () => undefined),
}));

const getMyNotifications = notificationsApi.getMyNotifications as jest.Mock;

const SHOW_OLDER = 'Daha eski bildirimleri göster';

/** `read` read notifications, newest first, then `unread` older unread ones; all of one instant. */
function readThenUnread(read: number, unread: number): AppNotification[] {
  return Array.from({ length: read + unread }, (_, index) => ({
    id: `n-${index}`,
    type: 'SYSTEM',
    channel: 'PUSH',
    title: `Bildirim ${index}`,
    body: 'Parkio',
    metadata: {},
    status: index < read ? 'READ' : 'SENT',
    createdAt: '2026-12-21T09:00:00Z',
    readAt: index < read ? '2026-12-21T09:30:00Z' : null,
  }));
}

/** The server's notifications, newest first. One without `paging` ignores the parameters, as today's does. */
function serve(all: AppNotification[], { paging = true } = {}) {
  const unread = () => all.filter((item) => item.status !== 'READ');
  const markRead = (item: AppNotification) =>
    Object.assign(item, { status: 'READ', readAt: '2026-12-21T10:00:00Z' });
  /** Set to hold back the answer to the next request for an older page. */
  const older: { wait: Promise<void> | null } = { wait: null };
  getMyNotifications.mockImplementation(async ({ limit = 50, before }: NotificationListOptions = {}) => {
    const start = paging && before ? all.findIndex((item) => item.id === before.id) + 1 : 0;
    const rows = all.slice(start, start + (paging ? limit : 50)).map((item) => ({ ...item }));
    if (before) await older.wait;
    return rows;
  });
  (notificationsApi.getMyUnreadCount as jest.Mock).mockImplementation(async () => ({ count: unread().length }));
  (notificationsApi.markRead as jest.Mock).mockImplementation(async (id: string) => ({
    ...markRead(all.find((item) => item.id === id)!),
  }));
  (notificationsApi.markAllRead as jest.Mock).mockImplementation(async () => {
    const marked = unread();
    marked.forEach(markRead);
    return { markedRead: marked.length };
  });
  return { older };
}

let client: QueryClient;

const tabState = { index: 0, routes: ['map', 'profile'].map((name) => ({ key: `${name}-key`, name })) };

/** The screen, with the tab bar that carries the unread badge. */
function renderScreen() {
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
  return render(
    <>
      <NotificationsScreen />
      <AppTabBar
        state={tabState}
        navigation={{ emit: () => ({ defaultPrevented: false }), navigate: jest.fn() }}
        onSharePress={jest.fn()}
      />
    </>,
    { wrapper },
  );
}

/** What the list holds; the FlatList draws only the first rows in a test. */
const loaded = () => client.getQueryData<NotificationPages>(notificationsKeys.all)?.pages ?? [];
const statusOf = (id: string) => loaded().flat().find((item) => item.id === id)?.status;

/** Past the server's 50 most recent, the list goes on (E2E-WC-19). */
describe('older notifications', () => {
  let announce: jest.SpyInstance;
  let clock: jest.SpyInstance | undefined;

  beforeEach(() => {
    jest.clearAllMocks();
    announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    useAuthStore.getState().setSession({
      id: 'user-a',
      email: 'a@parkio.dev',
      roles: ['USER'],
      status: 'ACTIVE',
      emailVerified: true,
    } as never);
  });

  afterEach(() => {
    announce.mockRestore();
    clock?.mockRestore();
    client.clear();
    act(() => useAuthStore.getState().clearSession());
  });

  it('loads them page by page to the last one, and the badge stays as it is', async () => {
    serve(readThenUnread(100, 20));
    renderScreen();
    expect(await screen.findByLabelText('Bildirim 0. Parkio')).toBeTruthy();
    expect(await screen.findByLabelText('Profil, 20 okunmamış bildirim')).toBeTruthy();

    fireEvent.press(screen.getByText(SHOW_OLDER));
    await waitFor(() => expect(loaded()).toHaveLength(2));
    fireEvent.press(await screen.findByText(SHOW_OLDER));
    await waitFor(() => expect(loaded()).toHaveLength(3));

    // Nothing older is left. The pages start where the one before ended, though all are of one instant.
    await waitFor(() => expect(screen.queryByText(SHOW_OLDER)).toBeNull());
    expect(getMyNotifications.mock.calls.map(([options]) => options.before?.id)).toEqual([undefined, 'n-49', 'n-99']);
    expect(screen.getByLabelText('Profil, 20 okunmamış bildirim')).toBeTruthy();
    fireEvent.press(screen.getByText('Okunmamış'));
    expect(await screen.findByLabelText('Bildirim 100. Parkio')).toBeTruthy();
  });

  it('offers none when the list ends exactly with the page', async () => {
    serve(readThenUnread(50, 0));
    renderScreen();

    expect(await screen.findByLabelText('Bildirim 0. Parkio')).toBeTruthy();
    expect(screen.queryByText(SHOW_OLDER)).toBeNull();
  });

  it('offers none against a server without paging, and still says where the unread ones are', async () => {
    serve(readThenUnread(50, 70), { paging: false });
    renderScreen();

    expect(await screen.findByLabelText('Bildirim 0. Parkio')).toBeTruthy();
    expect(screen.queryByText(SHOW_OLDER)).toBeNull();
    fireEvent.press(screen.getByText('Okunmamış'));
    expect(await screen.findByText(/Okunmamış 70 bildiriminiz bu listedeki son 50/)).toBeTruthy();
  });

  it('offers them while the filter shows none of the loaded ones, and marks an older one read', async () => {
    serve(readThenUnread(50, 2));
    renderScreen();
    expect(await screen.findByLabelText('Profil, 2 okunmamış bildirim')).toBeTruthy();
    fireEvent.press(screen.getByText('Okunmamış'));
    expect(await screen.findByText('Okunmamış 2 bildiriminiz daha eski bildirimler arasında.')).toBeTruthy();

    fireEvent.press(screen.getByText(SHOW_OLDER));
    fireEvent.press(await screen.findByLabelText('Bildirim 51. Parkio'));

    expect(await screen.findByLabelText('Profil, 1 okunmamış bildirim')).toBeTruthy();
    expect(notificationsApi.markRead).toHaveBeenCalledWith('n-51');
    expect(statusOf('n-51')).toBe('READ');
    // The page it is on was not fetched again for it.
    expect(getMyNotifications).toHaveBeenCalledTimes(2);
  });

  it('says that a filter found nothing so far, not that there are no notifications', async () => {
    serve(readThenUnread(60, 0));
    renderScreen();
    expect(await screen.findByLabelText('Bildirim 0. Parkio')).toBeTruthy();

    fireEvent.press(screen.getByText('Katkı'));

    expect(await screen.findByText('Yüklenen bildirimler arasında bu filtreye uyan yok.')).toBeTruthy();
    expect(screen.getByText(SHOW_OLDER)).toBeTruthy();
  });

  it('marks all of them read, the loaded older ones too', async () => {
    serve(readThenUnread(0, 60));
    renderScreen();
    expect(await screen.findByLabelText('Profil, 60 okunmamış bildirim')).toBeTruthy();
    fireEvent.press(await screen.findByText(SHOW_OLDER));
    await waitFor(() => expect(statusOf('n-59')).toBe('SENT'));

    fireEvent.press(screen.getByText('Tümünü okundu işaretle'));

    await waitFor(() => expect(statusOf('n-59')).toBe('READ'));
    expect(await screen.findByLabelText('Profil')).toBeTruthy();
  });

  it('leaves nothing unread when older ones are asked for right after marking all read', async () => {
    serve(readThenUnread(0, 60));
    renderScreen();
    expect(await screen.findByLabelText('Bildirim 0. Parkio')).toBeTruthy();
    expect(await screen.findByText(SHOW_OLDER)).toBeTruthy();
    const answerAsUsual = getMyNotifications.getMockImplementation()!;
    let answer = () => {};
    const wait = new Promise<void>((resolve) => {
      answer = resolve;
    });
    getMyNotifications.mockImplementationOnce((options) => wait.then(() => answerAsUsual(options)));

    fireEvent.press(await screen.findByText('Tümünü okundu işaretle'));
    await waitFor(() => expect(getMyNotifications).toHaveBeenCalledTimes(2));
    // Loading older ones now would take the refetch's place and keep the rows unread.
    fireEvent.press(screen.getByText(SHOW_OLDER));
    expect(getMyNotifications).toHaveBeenCalledTimes(2);
    answer();
    await waitFor(() => expect(screen.getByRole('button', { name: SHOW_OLDER })).toBeEnabled());
    fireEvent.press(screen.getByText(SHOW_OLDER));

    await waitFor(() => expect(loaded()).toHaveLength(2));
    expect(loaded().flat().filter((item) => item.status !== 'READ')).toEqual([]);
  });

  it('keeps a notification read that was marked while older ones were on their way', async () => {
    const all = readThenUnread(60, 0);
    Object.assign(all[0]!, { status: 'SENT', readAt: null });
    const { older } = serve(all);
    renderScreen();
    expect(await screen.findByLabelText('Profil, 1 okunmamış bildirim')).toBeTruthy();
    let answer = () => {};
    older.wait = new Promise((resolve) => {
      answer = resolve;
    });

    fireEvent.press(await screen.findByText(SHOW_OLDER));
    fireEvent.press(screen.getByLabelText('Bildirim 0. Parkio'));
    await waitFor(() => expect(statusOf('n-0')).toBe('READ'));
    await act(async () => answer());

    await waitFor(() => expect(loaded()).toHaveLength(2));
    expect(statusOf('n-0')).toBe('READ');
  });

  it('says to a screen reader which one is unread, and when each one came', async () => {
    clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-21T09:42:00Z'));
    const all = readThenUnread(1, 1);
    serve(all);
    renderScreen();

    const read = await screen.findByLabelText('Bildirim 0. Parkio');
    expect(read.props.accessibilityValue).toEqual({ text: '42 dk önce' });
    const unread = screen.getByLabelText('Bildirim 1. Parkio');
    expect(unread.props.accessibilityValue).toEqual({ text: 'Okunmamış, 42 dk önce' });
  });

  it('keeps the list, says that they could not be loaded, and offers them again', async () => {
    serve(readThenUnread(60, 0));
    renderScreen();
    expect(await screen.findByLabelText('Bildirim 0. Parkio')).toBeTruthy();
    // A refusal, which the client does not try again by itself.
    getMyNotifications.mockRejectedValueOnce(
      new ForbiddenError({ code: 'FORBIDDEN', message: 'x', traceId: 't', timestamp: '2026-12-21T10:00:00Z' }),
    );

    fireEvent.press(screen.getByText(SHOW_OLDER));

    const failure = await screen.findByText('Daha eski bildirimleriniz yüklenemedi.');
    expect(failure.props.accessibilityLiveRegion).toBe('polite');
    expect(announce).toHaveBeenLastCalledWith('Daha eski bildirimleriniz yüklenemedi.');
    expect(screen.getByLabelText('Bildirim 0. Parkio')).toBeTruthy();

    fireEvent.press(screen.getByText(SHOW_OLDER));

    // The last page takes the button away; a screen reader hears that it is there.
    expect(await screen.findByText('En son 60 bildiriminiz yüklendi.')).toBeTruthy();
    await waitFor(() => expect(announce).toHaveBeenLastCalledWith('En son 60 bildiriminiz yüklendi.'));
    expect(screen.queryByText('Daha eski bildirimleriniz yüklenemedi.')).toBeNull();
    expect(screen.queryByText(SHOW_OLDER)).toBeNull();
  });

  it('says nothing when a refresh took the place of the older ones', async () => {
    const { older } = serve(readThenUnread(60, 0));
    renderScreen();
    expect(await screen.findByLabelText('Bildirim 0. Parkio')).toBeTruthy();
    older.wait = new Promise(() => {});

    fireEvent.press(await screen.findByText(SHOW_OLDER));
    await waitFor(() => expect(getMyNotifications).toHaveBeenCalledTimes(2));
    await act(() => client.invalidateQueries({ queryKey: notificationsKeys.all }));

    await waitFor(() => expect(screen.getByRole('button', { name: SHOW_OLDER })).toBeEnabled());
    expect(loaded()).toHaveLength(1);
    expect(announce).not.toHaveBeenCalled();
  });

  it('says how many are loaded after a press only, and not under an empty filter', async () => {
    const all = readThenUnread(60, 0);
    serve(all);
    renderScreen();
    expect(await screen.findByLabelText('Bildirim 0. Parkio')).toBeTruthy();
    fireEvent.press(await screen.findByText(SHOW_OLDER));
    await waitFor(() => expect(announce).toHaveBeenLastCalledWith('En son 60 bildiriminiz yüklendi.'));
    announce.mockClear();

    all.unshift({ ...all[0]!, id: 'arrival', title: 'Yeni' });
    await act(() => client.refetchQueries({ queryKey: notificationsKeys.all }));

    expect(await screen.findByText('En son 61 bildiriminiz yüklendi.')).toBeTruthy();
    expect(announce).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText('Katkı'));

    expect(screen.queryByText('En son 61 bildiriminiz yüklendi.')).toBeNull();
  });
});
