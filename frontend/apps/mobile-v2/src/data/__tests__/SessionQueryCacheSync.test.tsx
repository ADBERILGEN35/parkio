import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { useAuthStore } from '@/state/authStore';
import { meKeys, notificationsKeys } from '../keys';
import { SessionQueryCacheSync } from '../SessionQueryCacheSync';

const userA = { id: 'user-a', email: 'a@parkio.dev', roles: ['USER'], status: 'ACTIVE' } as never;
const userB = { id: 'user-b', email: 'b@parkio.dev', roles: ['USER'], status: 'ACTIVE' } as never;

/** A user-scoped screen: it mounts with the session, as the signed-in screens do. */
function UnreadCount({ fetchUnread }: { fetchUnread: () => Promise<number> }) {
  const unread = useQuery({ queryKey: notificationsKeys.all, queryFn: fetchUnread });
  return <Text>{unread.isSuccess ? `unread ${unread.data}` : 'unread …'}</Text>;
}

function SignedInScreen({ fetchUnread }: { fetchUnread: () => Promise<number> }) {
  const signedIn = useAuthStore((s) => s.status === 'authenticated');
  return signedIn ? <UnreadCount fetchUnread={fetchUnread} /> : <Text>signed out</Text>;
}

/**
 * #673 on mobile: the cache was cleared in an effect after the identity change, and the removal
 * ran a microtask after the cancel. A user query that the new session's screens started in that
 * window was removed and its fetch cancelled, so it never showed (the race found on web).
 */
describe('SessionQueryCacheSync', () => {
  let client: QueryClient;

  beforeEach(() => {
    // No GC timers: they would keep jest running after the suite.
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
  });

  afterEach(() => {
    client.clear();
  });

  function renderApp(fetchUnread: () => Promise<number>) {
    return render(
      <QueryClientProvider client={client}>
        <SessionQueryCacheSync />
        <SignedInScreen fetchUnread={fetchUnread} />
      </QueryClientProvider>,
    );
  }

  it('lets the queries the new session starts at sign-in load', async () => {
    const fetchUnread = jest.fn(async () => 2);
    renderApp(fetchUnread);

    act(() => useAuthStore.getState().setSession(userA));

    expect(await screen.findByText('unread 2')).toBeOnTheScreen();
    expect(fetchUnread).toHaveBeenCalledTimes(1);
  });

  it('never shows the previous user’s data to the next user', async () => {
    renderApp(async () => (useAuthStore.getState().user?.id === 'user-a' ? 1 : 7));
    act(() => useAuthStore.getState().setSession(userA));
    expect(await screen.findByText('unread 1')).toBeOnTheScreen();
    client.setQueryData(meKeys.profile(), { id: 'user-a' });

    act(() => useAuthStore.getState().clearSession());
    // Cleared with the identity change itself, not after a render.
    expect(client.getQueryData(notificationsKeys.all)).toBeUndefined();
    expect(client.getQueryData(meKeys.profile())).toBeUndefined();
    act(() => useAuthStore.getState().setSession(userB));

    // User B's first render shows nothing of A's, then B's own count.
    expect(screen.queryByText('unread 1')).toBeNull();
    expect(await screen.findByText('unread 7')).toBeOnTheScreen();
  });

  it('discards a fetch still in flight when the user signs out', async () => {
    let resolveFetch: (value: number) => void = () => undefined;
    renderApp(
      () =>
        new Promise<number>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    act(() => useAuthStore.getState().setSession(userA));
    await waitFor(() => expect(client.getQueryCache().find({ queryKey: notificationsKeys.all })).toBeDefined());

    act(() => useAuthStore.getState().clearSession());
    await act(async () => resolveFetch(5));

    expect(client.getQueryData(notificationsKeys.all)).toBeUndefined();
    expect(screen.getByText('signed out')).toBeOnTheScreen();
  });
});
