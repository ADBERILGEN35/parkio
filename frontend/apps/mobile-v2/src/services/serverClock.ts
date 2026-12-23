import { AppState } from 'react-native';
import { apiClient } from '@/services/api';

/**
 * Server time for windows the server decides, such as the claim undo window (review N1): the HTTP
 * `Date` header of the latest answer of the shared client, carried forward on a monotonic timer, so
 * a phone clock that is wrong, or is changed, does not open or close such a window. Until an answer
 * with a readable `Date` has arrived the phone clock stands in; the server decides the outcome either
 * way.
 */
let anchor: { serverMs: number; monotonicMs: number; phoneMs: number } | null = null;

/** Time the phone slept since the anchor, as far as its own clock tells; see {@link addSleptTime}. */
let sleptMs = 0;

/** `Date` has whole seconds; an answer further behind than this was made earlier (HTTP cache). */
const OLD_DATE_MS = 2_000;

function monotonicNow(): number {
  const perf = globalThis.performance;
  return perf && typeof perf.now === 'function' ? perf.now() : Date.now();
}

/** The server's time counted only while the phone was awake: the real time is this or later. */
function awakeServerMs(from: NonNullable<typeof anchor>): number {
  return from.serverMs + (monotonicNow() - from.monotonicMs);
}

/** Takes the server's time from an answer's `Date` header (second resolution). */
export function recordServerDate(header: unknown): void {
  if (typeof header !== 'string') return;
  const serverMs = Date.parse(header);
  if (!Number.isFinite(serverMs)) return;
  // An answer from the HTTP cache keeps the `Date` it was first sent with.
  if (anchor && serverMs < awakeServerMs(anchor) - OLD_DATE_MS) return;
  anchor = { serverMs, monotonicMs: monotonicNow(), phoneMs: Date.now() };
  sleptMs = 0;
}

/**
 * The monotonic timer stands still while the phone sleeps, so on return to the app the time slept is
 * taken from the phone clock. That clock may have been changed instead; the next answer corrects it.
 */
export function addSleptTime(): void {
  if (!anchor) return;
  const awakeMs = monotonicNow() - anchor.monotonicMs;
  sleptMs = Math.max(0, Date.now() - anchor.phoneMs - awakeMs);
}

/** The server's time now, or null before any answer carried it. */
export function serverNowMs(): number | null {
  return anchor ? awakeServerMs(anchor) + sleptMs : null;
}

/** A reading of the phone's clock in the server's time; the reading itself before any answer. */
export function serverTimeAt(phoneMs: number): number {
  const server = serverNowMs();
  return server === null ? phoneMs : phoneMs + (server - Date.now());
}

/** Forget the server's time (tests, sign-out is not needed: the time is not the user's). */
export function resetServerClock(): void {
  anchor = null;
  sleptMs = 0;
}

/**
 * What is left of a deadline the server set, counted on the server's time, and when that is on the
 * phone's own clock (for "until HH:MM"). Null for an unreadable instant.
 */
export function serverDeadline(untilIso: string): { leftMs: number; onPhoneClockMs: number } | null {
  const until = Date.parse(untilIso);
  if (!Number.isFinite(until)) return null;
  const phoneNow = Date.now();
  const leftMs = until - (serverNowMs() ?? phoneNow);
  return { leftMs, onPhoneClockMs: phoneNow + leftMs };
}

interface ResponseLike {
  headers?: unknown;
}

function dateHeader(response: ResponseLike): unknown {
  const headers = response.headers as
    | ({ get?: (name: string) => unknown } & Record<string, unknown>)
    | undefined;
  if (!headers) return undefined;
  return typeof headers.get === 'function' ? headers.get('date') : headers['date'];
}

interface ClientLike {
  interceptors?: {
    response?: { use: (onFulfilled: <T extends ResponseLike>(response: T) => T) => unknown };
  };
}

let installed = false;

/** Reads the `Date` of every answer of the shared client; once. */
export function installServerClock(client: ClientLike | undefined = apiClient as unknown as ClientLike): void {
  if (installed || !client?.interceptors?.response) return;
  installed = true;
  client.interceptors.response.use((response) => {
    recordServerDate(dateHeader(response));
    return response;
  });
  AppState.addEventListener('change', (state) => {
    if (state === 'active') addSleptTime();
  });
}

installServerClock();
