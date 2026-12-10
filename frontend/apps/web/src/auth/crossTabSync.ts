const CHANNEL_NAME = 'parkio.auth';
/** Names the account whose session ended (WAUTH-08). */
const MESSAGE_VERSION = 2;
/** Names no account: what builds before WAUTH-08 send, and the only version they accept. */
const LEGACY_MESSAGE_VERSION = 1;
const SESSION_DESTRUCTION_TYPE = 'session-destroyed';
const MAX_SEEN_EVENTS = 100;
const IDENTIFIER = /^[A-Za-z0-9-]{1,128}$/;

export interface SessionDestructionMessage {
  readonly version: 2;
  readonly type: 'session-destroyed';
  readonly eventId: string;
  /** The account whose session ended, or null when the tab did not know it. */
  readonly userId: string | null;
}

/** The message of builds before WAUTH-08: it names no account. */
export interface LegacySessionDestructionMessage {
  readonly version: 1;
  readonly type: 'session-destroyed';
  readonly eventId: string;
}

interface CrossTabChannel {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  close?(): void;
}

export interface CrossTabSessionSync {
  /** Tells the other tabs that this tab's session of `userId` ended; null when it is not known. */
  broadcastSessionDestruction(userId: string | null): void;
  /**
   * Calls `onRemoteSessionDestruction` with the account whose session ended in another tab, or with
   * null when the message names none (an older build's).
   */
  subscribe(onRemoteSessionDestruction: (userId: string | null) => void): () => void;
  dispose(): void;
}

export interface CrossTabSessionSyncOptions {
  readonly createChannel?: (name: string) => CrossTabChannel | null;
  readonly createEventId?: () => string;
}

function defaultChannelFactory(name: string): CrossTabChannel | null {
  if (typeof BroadcastChannel === 'undefined') {
    return null;
  }
  return new BroadcastChannel(name);
}

function defaultEventId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function hasExactlyKeys(record: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(record);
  return keys.length === expected.length && keys.every((key) => expected.includes(key));
}

/**
 * The event and the account a valid message names (null: none), or null for anything else: a
 * message with credentials, identity details or other payload is never accepted.
 */
function readSessionDestruction(
  value: unknown,
): { readonly eventId: string; readonly userId: string | null } | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (
    record.type !== SESSION_DESTRUCTION_TYPE ||
    typeof record.eventId !== 'string' ||
    !IDENTIFIER.test(record.eventId)
  ) {
    return null;
  }
  if (record.version === LEGACY_MESSAGE_VERSION) {
    return hasExactlyKeys(record, ['version', 'type', 'eventId'])
      ? { eventId: record.eventId, userId: null }
      : null;
  }
  const { userId } = record;
  if (
    record.version !== MESSAGE_VERSION ||
    !hasExactlyKeys(record, ['version', 'type', 'eventId', 'userId']) ||
    !(userId === null || (typeof userId === 'string' && IDENTIFIER.test(userId)))
  ) {
    return null;
  }
  return { eventId: record.eventId, userId };
}

/**
 * Creates one credential-free cross-tab invalidation channel per application runtime. A message
 * names the account whose session ended (its id only), so a tab signed in as another account on
 * this browser can keep its own (WAUTH-08). Receiving a message never publishes another one;
 * session state is restored independently by each tab through the SDK lifecycle.
 */
export function createCrossTabSessionSync(
  options: CrossTabSessionSyncOptions = {},
): CrossTabSessionSync {
  const channel = (options.createChannel ?? defaultChannelFactory)(CHANNEL_NAME);
  const createEventId = options.createEventId ?? defaultEventId;
  const seenEventIds = new Set<string>();
  const listeners = new Set<(userId: string | null) => void>();

  const remember = (eventId: string) => {
    seenEventIds.add(eventId);
    if (seenEventIds.size > MAX_SEEN_EVENTS) {
      const oldest = seenEventIds.values().next().value as string | undefined;
      if (oldest) {
        seenEventIds.delete(oldest);
      }
    }
  };

  const handleMessage = (event: MessageEvent<unknown>) => {
    const destruction = readSessionDestruction(event.data);
    if (!destruction || seenEventIds.has(destruction.eventId)) {
      return;
    }
    // Remembered whatever the listeners make of it: the version 1 copy that follows is the same
    // event.
    remember(destruction.eventId);
    listeners.forEach((listener) => listener(destruction.userId));
  };

  channel?.addEventListener('message', handleMessage);

  let disposed = false;
  return Object.freeze({
    broadcastSessionDestruction(userId: string | null) {
      if (disposed || !channel) {
        return;
      }
      const eventId = createEventId();
      remember(eventId);
      channel.postMessage({
        version: MESSAGE_VERSION,
        type: SESSION_DESTRUCTION_TYPE,
        eventId,
        userId,
      } satisfies SessionDestructionMessage);
      // A tab still running a build from before WAUTH-08 accepts version 1 only, and ends its
      // session on it as before. A tab of this build handles the message above first, in posting
      // order, and drops this copy as an event it has seen.
      channel.postMessage({
        version: LEGACY_MESSAGE_VERSION,
        type: SESSION_DESTRUCTION_TYPE,
        eventId,
      } satisfies LegacySessionDestructionMessage);
    },

    subscribe(onRemoteSessionDestruction: (userId: string | null) => void) {
      if (disposed) {
        return () => {};
      }
      listeners.add(onRemoteSessionDestruction);
      return () => listeners.delete(onRemoteSessionDestruction);
    },

    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      channel?.removeEventListener('message', handleMessage);
      channel?.close?.();
      listeners.clear();
      seenEventIds.clear();
    },
  });
}
