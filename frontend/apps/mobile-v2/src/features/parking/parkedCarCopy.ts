import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';
import type { ParkingSessionResponse } from '@parkio/types';
import { tokenStorage } from '@/services/tokenStorage';
import { useAuthStore } from '@/state/authStore';
import { isValidParkingDestination } from './parkingLocationLinks';

/**
 * The running parking record as the server last gave it, kept on this phone so that the driver finds
 * the car where the server cannot be asked: in a garage, after a restart without a network
 * (PARKIO-ADR-PARKING-SESSION-OFFLINE-001, addition of 2026-12-24).
 *
 * It is only read: no action works on it, and nothing is sent later. It goes when the record ends or
 * the server says there is none, at the sign-out and with the account. The position is in no log and
 * in no event.
 */
export interface ParkedCarCopy {
  userId: string;
  sessionId: string;
  latitude: number;
  longitude: number;
  startedAt: string;
  /** Null unless the app knew one: a car park, a claimed spot's address, a place from the search. */
  placeName: string | null;
}

const COPY_KEY = 'parkio.parkedCar.v1';
/** Neither a backup nor the move to a new phone takes the position along. */
const ON_THIS_DEVICE: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
/** The keystore is made for short values, and an address can be long. */
const MAX_NAME_LENGTH = 120;

/** `copy` is undefined until the start of the app has read it. */
export const useParkedCarCopyStore = create<{ copy: ParkedCarCopy | null | undefined }>(() => ({
  copy: undefined,
}));

/** What the keystore holds; undefined while that is not known (not read yet, or a step failed). */
let stored: string | null | undefined;
let queue: Promise<void> = Promise.resolve();
/** The name of the place a record was started at; the server's record has none. */
let namedPlace: { sessionId: string; name: string } | null = null;

/** One step after the other, so that a removal is never overtaken by the write before it. */
function inOrder(step: () => Promise<void>): Promise<void> {
  queue = queue.then(step).catch(() => {
    // A keystore that fails costs the copy, never a screen or the sign-out. The next answer of the
    // server tries again.
    stored = undefined;
  });
  return queue;
}

function parseCopy(raw: string | null): ParkedCarCopy | null {
  if (raw === null) return null;
  try {
    const { userId, sessionId, latitude, longitude, startedAt, placeName } = JSON.parse(raw) as ParkedCarCopy;
    const complete =
      typeof userId === 'string' &&
      typeof sessionId === 'string' &&
      typeof startedAt === 'string' &&
      Number.isFinite(Date.parse(startedAt)) &&
      isValidParkingDestination(latitude, longitude);
    return complete
      ? {
          userId,
          sessionId,
          latitude,
          longitude,
          startedAt,
          placeName: typeof placeName === 'string' ? placeName : null,
        }
      : null;
  } catch {
    return null;
  }
}

/** At the start of the app. An answer of the server that came first counts more. */
export function loadParkedCarCopy(): Promise<void> {
  return inOrder(async () => {
    const read = () => SecureStore.getItemAsync(COPY_KEY, ON_THIS_DEVICE);
    // One failed read is tried again at once, as with the session.
    const raw = await read().catch(read);
    stored = raw;
    if (useParkedCarCopyStore.getState().copy === undefined) {
      useParkedCarCopyStore.setState({ copy: parseCopy(raw) });
    }
  });
}

export function forgetParkedCarCopy(): Promise<void> {
  namedPlace = null;
  useParkedCarCopyStore.setState({ copy: null });
  return inOrder(async () => {
    if (stored === null) return;
    await SecureStore.deleteItemAsync(COPY_KEY, ON_THIS_DEVICE);
    stored = null;
  });
}

/** Said by the flow that starts the record, before the record is known to the rest of the app. */
export function nameParkedCarPlace(sessionId: string, name: string | null | undefined): void {
  const text = name?.trim().slice(0, MAX_NAME_LENGTH);
  if (text) namedPlace = { sessionId, name: text };
}

/**
 * Every answer about the running record comes through here; null is the server's "there is none".
 * `spotAddress` is the address of the claimed spot, when the app has it.
 */
export function keepParkedCarCopy(
  session: ParkingSessionResponse | null,
  spotAddress?: string | null,
): Promise<void> {
  const { status, user } = useAuthStore.getState();
  // An answer that outlived its session belongs to nobody here.
  if (status !== 'authenticated' || !user) return Promise.resolve();
  if (session?.status !== 'ACTIVE' || !isValidParkingDestination(session.latitude, session.longitude)) {
    return forgetParkedCarCopy();
  }
  const { copy: before } = useParkedCarCopyStore.getState();
  nameParkedCarPlace(session.id, spotAddress);
  const copy: ParkedCarCopy = {
    userId: user.id,
    sessionId: session.id,
    latitude: session.latitude,
    longitude: session.longitude,
    startedAt: session.startedAt,
    placeName:
      (namedPlace?.sessionId === session.id ? namedPlace.name : null) ??
      (before?.sessionId === session.id ? before.placeName : null),
  };
  useParkedCarCopyStore.setState({ copy });
  return inOrder(async () => {
    const next = JSON.stringify(copy);
    if (stored === next) return;
    await SecureStore.setItemAsync(COPY_KEY, next, ON_THIS_DEVICE);
    stored = next;
  });
}

/** The copy, for the account whose session is open or waits to be restored; never another one's. */
export function useParkedCarCopy(): ParkedCarCopy | null {
  const copy = useParkedCarCopyStore((s) => s.copy);
  const userId = useAuthStore(
    (s) => s.user?.id ?? (s.status === 'restorePending' ? tokenStorage.getUserId() : null),
  );
  return copy && copy.userId === userId ? copy : null;
}

/**
 * The copy while the server has said nothing about the running record and cannot be asked: the phone
 * is offline, or the last request failed. It stays while a new request is on its way.
 */
export function useLastKnownParkedCar(active: {
  data: ParkingSessionResponse | null | undefined;
  errorUpdateCount: number;
  fetchStatus: 'fetching' | 'paused' | 'idle';
}): ParkedCarCopy | null {
  const copy = useParkedCarCopy();
  const unreachable = active.fetchStatus === 'paused' || active.errorUpdateCount > 0;
  return active.data === undefined && unreachable ? copy : null;
}

export function __resetParkedCarCopyForTests(): void {
  stored = undefined;
  queue = Promise.resolve();
  namedPlace = null;
  useParkedCarCopyStore.setState({ copy: undefined });
}
