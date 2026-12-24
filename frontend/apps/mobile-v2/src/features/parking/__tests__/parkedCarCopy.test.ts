import { renderHook, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import type { AuthResponse, ParkingSessionResponse } from '@parkio/types';
import {
  __stopAccountLeaveWatchForTests,
  watchAccountLeaves,
} from '@/features/auth/perUserState';
import { adoptSession, bootstrapSession, signOut } from '@/services/auth';
import { __resetSecureStoreCoordinatorForTests } from '@/services/secureStore';
import { tokenStorage } from '@/services/tokenStorage';
import { useAuthStore } from '@/state/authStore';
import {
  __resetParkedCarCopyForTests,
  keepParkedCarCopy,
  loadParkedCarCopy,
  nameParkedCarPlace,
  useParkedCarCopy,
} from '../parkedCarCopy';

const mockKeystore = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  getItemAsync: jest.fn(async (key: string) => mockKeystore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockKeystore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockKeystore.delete(key);
  }),
}));
jest.mock('@/services/api', () => ({
  authApi: {
    logout: jest.fn(async () => undefined),
    logoutAll: jest.fn(async () => undefined),
    refresh: jest.fn(),
  },
}));

const KEY = 'parkio.parkedCar.v1';
const write = SecureStore.setItemAsync as jest.Mock;
const read = SecureStore.getItemAsync as jest.Mock;
const remove = SecureStore.deleteItemAsync as jest.Mock;

const RUNNING: ParkingSessionResponse = {
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'ACTIVE',
  parkingSource: 'MANUAL',
  startedAt: '2026-12-24T07:30:00.000Z',
  endedAt: null,
  latitude: 38.4237,
  longitude: 27.1428,
  estimatedFee: '90.00',
  lastConfirmedAt: '2026-12-24T07:30:00.000Z',
  completionType: null,
};
const COPY = {
  userId: 'user-a',
  sessionId: RUNNING.id,
  latitude: 38.4237,
  longitude: 27.1428,
  startedAt: RUNNING.startedAt,
  placeName: null,
};

const signIn = (id: string) =>
  adoptSession({
    accessToken: `access-${id}`,
    refreshToken: `refresh-${id}`,
    tokenType: 'Bearer',
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
    user: { id, email: `${id}@example.test`, roles: ['USER'], status: 'ACTIVE', emailVerified: true },
  } as unknown as AuthResponse);

/** The process ended and the app is opened again: only the keystore is left. */
async function restart() {
  __resetParkedCarCopyForTests();
  await loadParkedCarCopy();
}

const shown = () => renderHook(() => useParkedCarCopy()).result.current;

describe('the copy of the running parking record', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockKeystore.clear();
    __resetSecureStoreCoordinatorForTests();
    __resetParkedCarCopyForTests();
    watchAccountLeaves();
    await signIn('user-a');
  });

  afterEach(() => __stopAccountLeaveWatchForTests());

  it('is there after a restart, with no more than the driver needs to find the car', async () => {
    await keepParkedCarCopy(RUNNING);
    expect(JSON.parse(mockKeystore.get(KEY) ?? '')).toEqual(COPY);

    await restart();
    expect(shown()).toEqual(COPY);
  });

  it('stays on this phone: neither a backup nor a new phone gets the position', async () => {
    await keepParkedCarCopy(RUNNING);
    expect(write).toHaveBeenLastCalledWith(KEY, expect.any(String), { keychainAccessible: 6 });
  });

  it('is written once for answers that say the same', async () => {
    await keepParkedCarCopy(RUNNING);
    const writes = write.mock.calls.length;
    await keepParkedCarCopy({ ...RUNNING, lastConfirmedAt: '2026-12-24T08:00:00.000Z' });
    expect(write).toHaveBeenCalledTimes(writes);
  });

  it.each<[string, () => unknown]>([
    ['the record ends', () => keepParkedCarCopy({ ...RUNNING, status: 'COMPLETED' })],
    ['the server says that there is none', () => keepParkedCarCopy(null)],
    ['the driver signs out', () => signOut()],
    ['the driver signs out everywhere', () => signOut({ allDevices: true })],
    ['the server ends the session', () => useAuthStore.getState().clearSession('expired')],
    ['another account signs in', () => signIn('user-b')],
  ])('goes when %s', async (_case, happens) => {
    await keepParkedCarCopy(RUNNING);
    expect(mockKeystore.has(KEY)).toBe(true);

    await happens();

    await waitFor(() => expect(mockKeystore.has(KEY)).toBe(false));
    useAuthStore.setState({ status: 'authenticated', user: { id: 'user-a' } as never });
    expect(shown()).toBeNull();
  });

  it('goes at a start without a session, when an earlier sign-out could not remove it', async () => {
    await keepParkedCarCopy(RUNNING);
    remove.mockImplementation(async (key: string) => {
      if (key === KEY) throw new Error('keystore busy');
      mockKeystore.delete(key);
    });
    await signOut();
    expect(shown()).toBeNull();
    expect(mockKeystore.has(KEY)).toBe(true);

    remove.mockImplementation(async (key: string) => void mockKeystore.delete(key));
    await restart();
    await bootstrapSession();
    await waitFor(() => expect(mockKeystore.has(KEY)).toBe(false));
  });

  it('is for the account it was made for, also while the session waits to be restored', async () => {
    await keepParkedCarCopy(RUNNING);

    useAuthStore.setState({ status: 'restorePending', user: null });
    expect(shown()).toEqual(COPY);
    await tokenStorage.persistSession({ accessToken: 'x', refreshToken: 'y', userId: 'user-b' });
    expect(shown()).toBeNull();

    useAuthStore.setState({ status: 'authenticated', user: { id: 'user-b' } as never });
    expect(shown()).toBeNull();
    useAuthStore.setState({ status: 'anonymous', user: null });
    expect(shown()).toBeNull();
  });

  it('is not written by an answer that comes after the sign-out', async () => {
    await signOut();
    await keepParkedCarCopy(RUNNING);
    expect(mockKeystore.has(KEY)).toBe(false);
  });

  it('is not left behind by a write that is slower than the removal after it', async () => {
    let finishWrite: () => void = () => undefined;
    write.mockImplementationOnce(
      (key: string, value: string) =>
        new Promise<void>((resolve) => {
          finishWrite = () => {
            mockKeystore.set(key, value);
            resolve();
          };
        }),
    );
    void keepParkedCarCopy(RUNNING);
    const removed = keepParkedCarCopy(null);
    await waitFor(() => expect(write).toHaveBeenCalledWith(KEY, expect.any(String), expect.anything()));
    finishWrite();
    await removed;
    expect(mockKeystore.has(KEY)).toBe(false);
  });

  it('does not come back when the keystore answers later than the server', async () => {
    await keepParkedCarCopy(RUNNING);
    const old = mockKeystore.get(KEY) ?? null;
    __resetParkedCarCopyForTests();
    let answer: (value: string | null) => void = () => undefined;
    read.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const loaded = loadParkedCarCopy();
    const removed = keepParkedCarCopy(null);
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(KEY, expect.anything()));

    answer(old);
    await Promise.all([loaded, removed]);
    expect(shown()).toBeNull();
    expect(mockKeystore.has(KEY)).toBe(false);
  });

  it.each([
    ['not JSON', '{"userId"'],
    ['no record', 'null'],
    ['another shape', '["user-a"]'],
    ['no position', JSON.stringify({ ...COPY, latitude: null })],
    ['a position off the earth', JSON.stringify({ ...COPY, latitude: 138.4 })],
    ['no start', JSON.stringify({ ...COPY, startedAt: 'yesterday' })],
  ])('shows nothing of a stored text that is %s', async (_case, text) => {
    mockKeystore.set(KEY, text);
    await restart();
    expect(shown()).toBeNull();
  });

  it('survives a keystore that fails once, reading and writing', async () => {
    write.mockRejectedValueOnce(new Error('keystore busy'));
    await keepParkedCarCopy(RUNNING);
    expect(mockKeystore.has(KEY)).toBe(false);
    await keepParkedCarCopy(RUNNING);
    expect(mockKeystore.has(KEY)).toBe(true);

    __resetParkedCarCopyForTests();
    read.mockRejectedValueOnce(new Error('keystore busy'));
    await loadParkedCarCopy();
    expect(shown()).toEqual(COPY);
  });

  it('carries the name of the place as long as the record runs, and not on to the next one', async () => {
    nameParkedCarPlace(RUNNING.id, '  Konak Katlı Otopark ');
    await keepParkedCarCopy(RUNNING);
    await keepParkedCarCopy({ ...RUNNING, lastConfirmedAt: '2026-12-24T08:00:00.000Z' });
    await restart();
    await keepParkedCarCopy(RUNNING);
    expect(shown()?.placeName).toBe('Konak Katlı Otopark');

    await keepParkedCarCopy({ ...RUNNING, id: 'a0c3d1f0-0000-4000-8000-000000000002' });
    expect(shown()?.placeName).toBeNull();
    await keepParkedCarCopy(
      { ...RUNNING, id: 'a0c3d1f0-0000-4000-8000-000000000003' },
      `Kıbrıs Şehitleri Caddesi ${'x'.repeat(300)}`,
    );
    expect(shown()?.placeName).toMatch(/^Kıbrıs Şehitleri Caddesi x+$/);
    expect(shown()?.placeName).toHaveLength(120);
  });

  it('writes the position into no log, also when the keystore fails', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation(() => undefined),
    );
    write.mockRejectedValueOnce(new Error('keystore busy'));
    await keepParkedCarCopy(RUNNING);
    await keepParkedCarCopy(RUNNING);
    await signOut();
    const said = JSON.stringify(logs.flatMap((log) => log.mock.calls));
    logs.forEach((log) => log.mockRestore());
    expect(said).not.toMatch(/38[.,]42|27[.,]14/);
  });
});
