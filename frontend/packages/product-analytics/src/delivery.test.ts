import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductAnalyticsClient, createMemoryStorage } from './client';
import { PostHogHttpTransport, PostHogSendError } from './posthogHttp';
import type { CapturedAnalyticsEvent } from './types';

interface SentEvent {
  event: string;
  uuid: string;
  properties: { deferred: boolean };
}

/**
 * A fake vendor endpoint behind the global fetch: answers each request with the next status
 * (0 = the network fails), then 200.
 */
function fakeVendor(statuses: number[]) {
  const requests: SentEvent[][] = [];
  const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { batch: SentEvent[] };
    requests.push(body.batch);
    const status = statuses.shift() ?? 200;
    if (status === 0) throw new TypeError('network down');
    return new Response(status === 429 ? 'slow down' : '{"status":1}', {
      status,
      headers: status === 429 ? { 'Retry-After': '30' } : {},
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  const sent = (name: string) => requests.flat().filter((e) => e.event === name);
  return { requests, sent };
}

async function grantedClient(now: () => number) {
  const client = new ProductAnalyticsClient({
    platform: 'mobile_v2',
    storage: createMemoryStorage(),
    vendorEnabled: true,
    allowTestSink: true,
    posthog: { apiKey: 'phc_testOnlyKey123', host: 'https://parkio-y04a-sink.test' },
    now,
  });
  await client.init();
  await client.setConsent('granted');
  return client;
}

/** Lets the client's promise chains (send, requeue, next flush) settle. */
async function settle() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

describe('events that could not be sent', () => {
  let now = 1_700_000_000_000;

  beforeEach(() => {
    vi.useFakeTimers();
    now = 1_700_000_000_000;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('are sent again after a back-off, with the uuid of the first attempt', async () => {
    // analytics_session_started goes out; the phone is offline for map_ready.
    const vendor = fakeVendor([200, 0]);
    const client = await grantedClient(() => now);
    client.track('map_ready');
    await settle();
    expect(vendor.sent('map_ready')).toHaveLength(1);
    expect(client.getQueuedForTests().map((e) => e.name)).toEqual(['map_ready']);

    now += 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();

    const attempts = vendor.sent('map_ready');
    expect(attempts).toHaveLength(2);
    expect(attempts[1]!.uuid).toBe(attempts[0]!.uuid);
    expect(attempts[1]!.properties.deferred).toBe(true);
    expect(client.getQueuedForTests()).toHaveLength(0);
    client.dispose();
  });

  it('go out with the next successful send, without waiting for the back-off', async () => {
    const vendor = fakeVendor([0]);
    const client = await grantedClient(() => now);
    await settle();
    expect(client.getQueuedForTests().map((e) => e.name)).toEqual(['analytics_session_started']);

    client.track('map_ready');
    await settle();

    expect(vendor.sent('analytics_session_started')).toHaveLength(2);
    expect(client.getQueuedForTests()).toHaveLength(0);
    client.dispose();
  });

  it('wait for the Retry-After of a 429 before they are sent again', async () => {
    const vendor = fakeVendor([429]);
    const client = await grantedClient(() => now);
    await settle();
    expect(vendor.sent('analytics_session_started')).toHaveLength(1);

    now += 20_000;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(vendor.sent('analytics_session_started')).toHaveLength(1);

    now += 15_000;
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(vendor.sent('analytics_session_started')).toHaveLength(2);
    expect(client.getQueuedForTests()).toHaveLength(0);
    client.dispose();
  });

  it('are sent when the app goes to the background', async () => {
    const vendor = fakeVendor([0]);
    const client = await grantedClient(() => now);
    await settle();
    expect(client.getQueuedForTests()).toHaveLength(1);

    client.setForeground(false);
    await settle();

    expect(vendor.sent('analytics_session_started')).toHaveLength(2);
    expect(client.getQueuedForTests()).toHaveLength(0);
    client.dispose();
  });

  it('schedule nothing once the client is disposed', async () => {
    const vendor = fakeVendor([0]);
    const client = await grantedClient(() => now);
    await settle();
    client.dispose();

    now += 10 * 60_000;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(vendor.requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('count the events of an oversized slice as dropped and re-queue only the unsettled rest', async () => {
    // Rate limited: the session start and three events wait in the queue.
    fakeVendor([429]);
    const client = await grantedClient(() => now);
    await settle();
    client.track('map_ready');
    client.track('map_ready');
    client.track('map_ready');
    const send = vi
      .spyOn(PostHogHttpTransport.prototype, 'send')
      .mockRejectedValueOnce(
        new PostHogSendError('http_5xx', 'posthog_http_503', 503, undefined, 1, 1),
      );
    const before = client.getDropCount();
    const queued = client.getQueuedForTests().length;
    expect(queued).toBe(4);
    now += 31_000;
    await client.flush();

    expect(send).toHaveBeenCalledTimes(1);
    expect(client.getDropCount()).toBe(before + 1);
    expect(client.getQueuedForTests()).toHaveLength(queued - 2);
    send.mockRestore();
    client.dispose();
  });

  it('leave no timer behind while nothing waits', async () => {
    fakeVendor([]);
    const client = await grantedClient(() => now);
    client.track('map_ready');
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    client.dispose();
  });
});

describe('PostHogHttpTransport delivery report', () => {
  const event = (seq: number, params?: CapturedAnalyticsEvent['params']): CapturedAnalyticsEvent => ({
    name: 'map_ready',
    occurredAtMs: 1_700_000_000_000,
    seq,
    analyticsSessionId: 'as_1',
    params,
  });

  it('says how many events reached the vendor before a later slice failed', async () => {
    const statuses = [200, 503];
    const fetchImpl = vi.fn(async () => new Response('', { status: statuses.shift() ?? 200 }));
    const transport = new PostHogHttpTransport({
      apiKey: 'phc_testOnlyKey123',
      host: 'https://eu.i.posthog.com',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      batchSize: 2,
    });

    const failure = await transport.send([event(1), event(2), event(3)]).catch((error) => error);

    expect(failure).toBeInstanceOf(PostHogSendError);
    expect(failure).toMatchObject({ kind: 'http_5xx', deliveredCount: 2 });
  });

  it('measures the body limit in bytes, not in UTF-16 units', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 200 }));
    const probe = new PostHogHttpTransport({
      apiKey: 'phc_testOnlyKey123',
      host: 'https://eu.i.posthog.com',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const wide = event(1, { screenName: 'ğ'.repeat(200) } as never);
    await probe.send([wide]);
    const sentBody = String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(new TextEncoder().encode(sentBody).length).toBeGreaterThan(sentBody.length + 10);

    const limited = new PostHogHttpTransport({
      apiKey: 'phc_testOnlyKey123',
      host: 'https://eu.i.posthog.com',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      // Above the character count, below the byte count.
      maxBodyBytes: sentBody.length + 10,
    });
    await expect(limited.send([wide])).rejects.toMatchObject({ kind: 'payload' });
  });

  it('still sends the later slices that fit after one that is too large', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 200 }));
    const transport = new PostHogHttpTransport({
      apiKey: 'phc_testOnlyKey123',
      host: 'https://eu.i.posthog.com',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      batchSize: 1,
      maxBodyBytes: 2_000,
    });
    const huge = event(1, { screenName: 'x'.repeat(5_000) } as never);

    const failure = await transport.send([huge, event(2), event(3)]).catch((error) => error);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(failure).toMatchObject({ kind: 'payload', deliveredCount: 2, droppedCount: 1 });
  });

  it('counts an oversized slice as dropped when a later slice fails', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 503 }));
    const transport = new PostHogHttpTransport({
      apiKey: 'phc_testOnlyKey123',
      host: 'https://eu.i.posthog.com',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      batchSize: 1,
      maxBodyBytes: 2_000,
    });
    const huge = event(1, { screenName: 'x'.repeat(5_000) } as never);

    const failure = await transport.send([huge, event(2), event(3)]).catch((error) => error);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(failure).toMatchObject({ kind: 'http_5xx', deliveredCount: 0, droppedCount: 1 });
  });

  it('sends no further slice once it is disposed', async () => {
    let transport: PostHogHttpTransport | null = null;
    const fetchImpl = vi.fn(async () => {
      transport?.dispose();
      return new Response('', { status: 200 });
    });
    transport = new PostHogHttpTransport({
      apiKey: 'phc_testOnlyKey123',
      host: 'https://eu.i.posthog.com',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      batchSize: 1,
    });

    await transport.send([event(1), event(2), event(3)]);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('analytics consent belongs to the signed-in person', () => {
  it('is reset to not asked at sign-out, in memory and in storage', async () => {
    const storage = createMemoryStorage();
    const client = new ProductAnalyticsClient({ platform: 'web', storage, vendorEnabled: false });
    const capture = client.useLocalCapture();
    await client.init();
    await client.setConsent('granted');

    await client.resetIdentity();

    expect(client.getConsent()).toBe('unset');
    const before = capture.events.length;
    client.track('map_ready');
    expect(capture.events.length).toBe(before);

    const nextLaunch = new ProductAnalyticsClient({ platform: 'web', storage, vendorEnabled: false });
    await nextLaunch.init();
    expect(nextLaunch.getConsent()).toBe('unset');
  });

  it('a refusal is reset too, so the next person is asked again', async () => {
    const client = new ProductAnalyticsClient({
      platform: 'web',
      storage: createMemoryStorage(),
      vendorEnabled: false,
    });
    await client.init();
    await client.setConsent('denied');

    await client.resetIdentity();

    expect(client.getConsent()).toBe('unset');
  });
});
