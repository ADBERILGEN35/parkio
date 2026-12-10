import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCrossTabSessionSync,
  type LegacySessionDestructionMessage,
  type SessionDestructionMessage,
} from './crossTabSync';

const USER_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';

class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = [];
  readonly posted: unknown[] = [];
  private readonly listeners = new Set<(event: MessageEvent<unknown>) => void>();

  constructor(readonly name: string) {
    FakeBroadcastChannel.instances.push(this);
  }

  postMessage(data: unknown) {
    this.posted.push(data);
    for (const instance of FakeBroadcastChannel.instances) {
      if (instance !== this && instance.name === this.name) {
        instance.deliver(data);
      }
    }
  }

  addEventListener(_type: 'message', listener: (event: MessageEvent<unknown>) => void) {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'message', listener: (event: MessageEvent<unknown>) => void) {
    this.listeners.delete(listener);
  }

  deliver(data: unknown) {
    this.listeners.forEach((listener) => listener({ data } as MessageEvent<unknown>));
  }

  close() {
    this.listeners.clear();
  }
}

function createSync(eventId = 'event-1') {
  return createCrossTabSessionSync({
    createChannel: (name) => new FakeBroadcastChannel(name),
    createEventId: () => eventId,
  });
}

beforeEach(() => {
  FakeBroadcastChannel.instances = [];
});

describe('credential-free cross-tab session destruction', () => {
  // WAUTH-08: the account's id, nothing else about it, and a version 1 copy for older builds.
  it('broadcasts only the versioned non-sensitive invalidation envelope, naming the account', () => {
    const sync = createSync('event-safe-1');
    const receivingChannel = new FakeBroadcastChannel('parkio.auth');
    const received: unknown[] = [];
    receivingChannel.addEventListener('message', (event) => received.push(event.data));

    sync.broadcastSessionDestruction(USER_ID);

    expect(received).toEqual([
      { version: 2, type: 'session-destroyed', eventId: 'event-safe-1', userId: USER_ID },
      { version: 1, type: 'session-destroyed', eventId: 'event-safe-1' },
    ]);
    const serialized = JSON.stringify(received);
    expect(serialized).not.toMatch(
      /accessToken|refreshToken|authorization|email|roles|"user"|coordinates|payload/i,
    );
  });

  it('names no account when the tab does not know it', () => {
    const sync = createSync('event-safe-2');
    const receivingChannel = new FakeBroadcastChannel('parkio.auth');
    const received: unknown[] = [];
    receivingChannel.addEventListener('message', (event) => received.push(event.data));

    sync.broadcastSessionDestruction(null);

    expect(received[0]).toEqual({
      version: 2,
      type: 'session-destroyed',
      eventId: 'event-safe-2',
      userId: null,
    });
  });

  it('tells the listener which account a message names, and none for an older build', () => {
    const sync = createSync();
    const onRemoteDestruction = vi.fn();
    sync.subscribe(onRemoteDestruction);
    const ownChannel = FakeBroadcastChannel.instances[0]!;

    ownChannel.deliver({
      version: 2,
      type: 'session-destroyed',
      eventId: 'remote-named',
      userId: USER_ID,
    } satisfies SessionDestructionMessage);
    ownChannel.deliver({
      version: 1,
      type: 'session-destroyed',
      eventId: 'remote-legacy',
    } satisfies LegacySessionDestructionMessage);

    expect(onRemoteDestruction.mock.calls).toEqual([[USER_ID], [null]]);
  });

  it('hears a broadcast once, from its named message, not again from the version 1 copy', () => {
    const sender = createSync('event-pair-1');
    const receiver = createSync('event-pair-2');
    const onRemoteDestruction = vi.fn();
    receiver.subscribe(onRemoteDestruction);

    sender.broadcastSessionDestruction(USER_ID);

    expect(onRemoteDestruction.mock.calls).toEqual([[USER_ID]]);
  });

  it('handles a remote destruction event once', () => {
    const sync = createSync();
    const onRemoteDestruction = vi.fn();
    sync.subscribe(onRemoteDestruction);

    new FakeBroadcastChannel('parkio.auth').postMessage({
      version: 1,
      type: 'session-destroyed',
      eventId: 'remote-1',
    } satisfies LegacySessionDestructionMessage);

    expect(onRemoteDestruction).toHaveBeenCalledTimes(1);
  });

  it('deduplicates repeated event identifiers', () => {
    const sync = createSync();
    const onRemoteDestruction = vi.fn();
    sync.subscribe(onRemoteDestruction);
    const ownChannel = FakeBroadcastChannel.instances[0]!;
    const message: LegacySessionDestructionMessage = {
      version: 1,
      type: 'session-destroyed',
      eventId: 'duplicate-1',
    };

    ownChannel.deliver(message);
    ownChannel.deliver(message);

    expect(onRemoteDestruction).toHaveBeenCalledTimes(1);
  });

  it('does not echo a remotely received event', () => {
    const first = createSync('first-event');
    const second = createSync('second-event');
    const onSecond = vi.fn();
    second.subscribe(onSecond);

    first.broadcastSessionDestruction(USER_ID);

    expect(onSecond).toHaveBeenCalledTimes(1);
    // The named message and its version 1 copy, both from the first tab.
    expect(FakeBroadcastChannel.instances.flatMap((channel) => channel.posted)).toHaveLength(2);
  });

  it('rejects envelopes with credentials, identity, or backend payload fields', () => {
    const sync = createSync();
    const onRemoteDestruction = vi.fn();
    sync.subscribe(onRemoteDestruction);
    const ownChannel = FakeBroadcastChannel.instances[0]!;

    ownChannel.deliver({
      version: 1,
      type: 'session-destroyed',
      eventId: 'unsafe-1',
      accessToken: 'secret',
    });
    ownChannel.deliver({
      version: 1,
      type: 'session-destroyed',
      eventId: 'unsafe-2',
      user: { email: 'tester@parkio.dev' },
    });
    ownChannel.deliver({
      version: 2,
      type: 'session-destroyed',
      eventId: 'unsafe-3',
      userId: USER_ID,
      accessToken: 'secret',
    });
    ownChannel.deliver({
      version: 2,
      type: 'session-destroyed',
      eventId: 'unsafe-4',
      userId: { email: 'tester@parkio.dev' },
    });
    ownChannel.deliver({ version: 2, type: 'session-destroyed', eventId: 'unsafe-5' });
    ownChannel.deliver({
      version: 3,
      type: 'session-destroyed',
      eventId: 'unsafe-6',
      userId: USER_ID,
    });

    expect(onRemoteDestruction).not.toHaveBeenCalled();
  });

  it('unsubscribes, disposes, and degrades without BroadcastChannel', () => {
    const sync = createSync();
    const onRemoteDestruction = vi.fn();
    const unsubscribe = sync.subscribe(onRemoteDestruction);
    const ownChannel = FakeBroadcastChannel.instances[0]!;

    unsubscribe();
    ownChannel.deliver({ version: 1, type: 'session-destroyed', eventId: 'remote-2' });
    sync.dispose();
    expect(() => sync.broadcastSessionDestruction(USER_ID)).not.toThrow();

    const unavailable = createCrossTabSessionSync({ createChannel: () => null });
    expect(() => unavailable.broadcastSessionDestruction(USER_ID)).not.toThrow();
    expect(() => unavailable.dispose()).not.toThrow();
    expect(onRemoteDestruction).not.toHaveBeenCalled();
  });
});
